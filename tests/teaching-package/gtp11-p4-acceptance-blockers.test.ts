/**
 * Focused regression suite for the 3 confirmed P4 acceptance blockers and their valid
 * recovery paths (OpenMAIC g5.v16 only):
 *
 * 1. Objective-bound required assessment preservation across repair, repeated regeneration,
 *    and saves (including pre-existing scenes carrying `ACTIVITY_AUTHORITY_MISSING` with no
 *    surviving activity).
 * 2. Complete one-to-one source mapping for book-choice grading at both generation and grade
 *    time (accept reordering; reject missing, extra, duplicate, invented, ambiguous, wrong-key,
 *    and missing-source options).
 * 3. Derived insertion payoff obligations preserved across narration-only regeneration, full
 *    regeneration, and lifecycle rechecks under the approved D2 policy, clearing when the
 *    payoff is delivered.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';
import type { SceneOutline } from '@openmaic/generation';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import {
  ACTIVITY_AUTHORITY_MISSING_CODE,
  activityGateFor,
  settleActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { insertOneScene } from '@/lib/server/teaching-package/insert-one-scene';
import {
  INTENT_DROPPED,
  INTENT_DROPPED_AFTER_FIX,
  withLiveIntentMarks,
} from '@/lib/server/teaching-package/intent-preservation';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import { slidesNeedingRegeneration } from '@/lib/server/teaching-package/lifecycle';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import type { AppScene } from '@/lib/types/stage';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const STAGE_ID = 'stage-p4-blockers';
const stage = {
  id: STAGE_ID,
  name: 'Stage P4 Blockers',
  createdAt: 1,
  updatedAt: 1,
  language: 'ar',
  subjectCode: 'PHYSICS',
} as unknown as AppStage;

const slideOutline = {
  id: 'o1',
  type: 'slide',
  title: 'Geometry Practice',
  order: 1,
  sourceContentUnitIds: ['u-1'],
} as unknown as SceneOutline;

const squareItem: BindableGuideItem = {
  contentUnitId: 'u-1',
  number: 1,
  letter: 'A',
  display: '1A',
  answer: { type: 'number', value: 12, unit: 'سم' },
  questionText: 'أوجد طول ضلع المربع الذي محيطه 48 سم',
};

const altSameUnitItem: BindableGuideItem = {
  contentUnitId: 'u-1',
  number: 1,
  letter: 'B',
  display: '1B',
  answer: { type: 'number', value: 15, unit: 'سم' },
  questionText: 'أوجد طول ضلع المربع الذي محيطه 60 سم',
};

const guardForU1 = {
  planOf: (id: string) =>
    id === 'o1'
      ? {
          role: 'try',
          items: [
            { ...squareItem, label: squareItem.display, element: 'try_it' },
            { ...altSameUnitItem, label: altSameUnitItem.display, element: 'try_it' },
          ],
        }
      : undefined,
  checkNarration: () => [],
  itemQuestionText: (resolved: { display: string }) =>
    resolved.display === '1B' ? altSameUnitItem.questionText : squareItem.questionText,
} as unknown as GuideAnswerGuard;

const speech: Action = { id: 's1', type: 'speech', text: 'شرح المفهوم الأساسي.' } as Action;

const makeActivity = (over: Record<string, unknown> = {}): ActivityAction =>
  ({
    id: 'act-1',
    type: 'activity',
    pattern: 'independent_application',
    prompt: 'حل السؤال 1A: ما طول الضلع؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '12', unit: 'سم' },
    help: { explanation: 'شرح مولّد' },
    ...over,
  }) as unknown as ActivityAction;

const governedV16 = {
  flowContext: {
    teachingModelKey: 'g5',
    teachingModelVersion: 'g5.v16',
    stageKey: 'outcome_check_understanding',
    flowIndex: 2,
    instructions: 'Check independent application.',
  } as never,
  resolvedSkills: [],
  teachingModel: { key: 'g5', version: 'g5.v16' },
};

const dummyContent = async () => ({
  elements: [
    {
      id: 'text-1',
      type: 'text',
      content: '<p>Practice</p>',
      left: 10,
      top: 10,
      width: 300,
      height: 50,
      rotate: 0,
      defaultFontName: 'Inter',
      defaultColor: '#111111',
    },
  ],
});

describe('Blocker 1: objective-bound required assessments across repair and repeated regeneration', () => {
  it('unrelated trusted arithmetic cannot satisfy the square-side geometry assessment during repair', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardForU1, slideOutline)!;
    const initial = makeActivity();
    const unrelated = makeActivity({
      id: 'other-activity',
      prompt: 'احسب 10 ÷ 2',
      key: { kind: 'numeric', value: '5' },
      authority: { source: 'calculation' },
    });
    expect(verifyActivityBinding(unrelated, [], { requireBinding: true })).toMatchObject({
      authority: 'deterministic_calculation',
    });

    const reask = vi.fn(async () => [speech, unrelated as Action]);
    const missing = vi.fn();
    await settleActivityGate(gate, [speech, initial as Action], reask, {
      onAuthorityMissing: missing,
    });

    // Bounded to one repair request; unrelated arithmetic does not clear the blocker.
    expect(reask).toHaveBeenCalledTimes(1);
    expect(missing).toHaveBeenCalled();
  });

  it('a trusted alternative bound to the same unit/objective satisfies the square-side assessment', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardForU1, slideOutline)!;
    const initial = makeActivity();
    const sameObjectiveAlt = makeActivity({
      id: 'alt-same-unit',
      prompt: 'حل السؤال 1B: ما طول ضلع المربع؟',
      key: { kind: 'numeric', value: '15', unit: 'سم' },
      authority: { source: 'guide_item', item: '1B' },
    });

    const reask = vi.fn(async () => [speech, sameObjectiveAlt as Action]);
    const missing = vi.fn();
    const out = await settleActivityGate(gate, [speech, initial as Action], reask, {
      onAuthorityMissing: missing,
    });

    expect(reask).toHaveBeenCalledTimes(1);
    expect(missing).not.toHaveBeenCalled();
    expect((out[1] as ActivityAction).authority).toMatchObject({
      source: 'guide_item',
      unitId: 'u-1',
      number: 1,
      letter: 'B',
    });
  });

  it('a verified distance-and-speed exercise from the same source unit cannot replace the required square-side assessment, and preserves the unresolved obligation across regeneration', async () => {
    const sameUnitDistance: BindableGuideItem = {
      contentUnitId: squareItem.contentUnitId,
      number: 2,
      letter: 'B',
      display: '2B',
      answer: { type: 'number', value: 20, unit: 'م' },
      questionText: 'احسب المسافة المقطوعة خلال 4 ثوانٍ بسرعة 5 م/ث',
    };
    const sameUnitGuard = {
      ...guardForU1,
      planOf: (id: string) =>
        id === 'o1'
          ? {
              role: 'try',
              items: [squareItem, altSameUnitItem, sameUnitDistance].map((item) => ({
                ...item,
                label: item.display,
                element: 'try_it',
              })),
            }
          : undefined,
      itemQuestionText: (item: { display: string }) =>
        item.display === '2B'
          ? sameUnitDistance.questionText
          : item.display === '1B'
            ? altSameUnitItem.questionText
            : squareItem.questionText,
    } as unknown as GuideAnswerGuard;

    const gate = activityGateFor(V16, 'PHYSICS', sameUnitGuard, slideOutline)!;
    const distanceReplacement = makeActivity({
      id: 'distance-exercise',
      prompt: 'حل السؤال 2B: احسب المسافة المقطوعة خلال 4 ثوانٍ بسرعة 5 م/ث',
      key: { kind: 'numeric', value: '20', unit: 'م' },
      authority: { source: 'guide_item', item: '2B' },
    });
    expect(
      verifyActivityBinding(distanceReplacement, [squareItem, sameUnitDistance]),
    ).toMatchObject({
      authority: 'teacher_guide',
    });

    const repair = vi.fn(async () => [speech, distanceReplacement as Action]);
    const missingCalls: Array<{
      findings: readonly unknown[];
      unresolved?: readonly unknown[];
    }> = [];
    const settled = await settleActivityGate(gate, [speech, makeActivity() as Action], repair, {
      onAuthorityMissing: (findings, unresolved) =>
        void missingCalls.push({ findings, unresolved }),
    });

    // Bounded to one repair request; same-unit distance task does NOT clear the geometry blocker.
    expect(repair).toHaveBeenCalledTimes(1);
    expect(settled[1]).toMatchObject({ id: 'distance-exercise', authority: { number: 2 } });
    expect(missingCalls).toHaveLength(1);
    expect(missingCalls[0]!.unresolved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pattern: 'independent_application',
          taskIdentity: 'guide_item:u-1:1:A',
        }),
      ]),
    );

    // Persisting that unresolved obligation on the scene keeps ACTIVITY_AUTHORITY_MISSING
    // across a subsequent regeneration that still only emits the unrelated distance question.
    const blockedScene = {
      id: 's-same-unit',
      stageId: STAGE_ID,
      outlineId: 'o1',
      order: 1,
      title: 'Geometry Practice',
      type: 'slide',
      createdAt: 1,
      updatedAt: 1,
      sourceContentUnitIds: ['u-1'],
      content: {
        type: 'slide',
        contentRole: 'explanation',
        contentKind: 'concept',
        canvas: { id: 'c1', type: 'content', elements: [], viewportSize: 1000 },
      },
      actions: settled,
      generationIssues: [
        {
          code: ACTIVITY_AUTHORITY_MISSING_CODE,
          message: 'missing square-side assessment',
          requiredObligations: missingCalls[0]!.unresolved,
        },
      ],
    } as unknown as AppScene;

    const regenStillUnrelated = await regenerateOneScene({
      scene: blockedScene,
      scenes: [blockedScene],
      stage,
      outlineSnapshot: {
        outlines: [slideOutline],
        createdAt: 1,
        updatedAt: 1,
      } as unknown as AppDocumentOutline,
      instruction: 'Clarify wording',
      teachingModel: V16,
      governed: governedV16,
      aiCallFor: () => async () => '',
      registerPolicy: null,
      refuseFallbackActions: true,
      narrationOnly: true,
      generateActions: vi.fn(async () => [
        speech,
        makeActivity({
          id: 'distance-calc',
          prompt: 'احسب 4 × 5',
          key: { kind: 'numeric', value: '20' },
          authority: { source: 'calculation' },
        }) as Action,
      ]) as never,
      now: () => 45,
    });
    if (!regenStillUnrelated.ok) throw new Error(JSON.stringify(regenStillUnrelated));
    expect(regenStillUnrelated.scene.generationIssues?.map((i) => i.code) ?? []).toContain(
      ACTIVITY_AUTHORITY_MISSING_CODE,
    );
  });

  it.each([
    ['narration-only', true],
    ['full-slide', false],
  ])(
    '%s repeated regeneration keeps ACTIVITY_AUTHORITY_MISSING while required task is absent, and clears once restored for the same objective',
    async (_, narrationOnly) => {
      const preActivity = makeActivity({
        authority: { source: 'calculation' },
        prompt: 'احسب 10 ÷ 2',
        key: { kind: 'numeric', value: '5' },
      });
      const preScene = {
        id: 's1',
        stageId: STAGE_ID,
        outlineId: 'o1',
        order: 1,
        title: 'Practice',
        type: 'slide',
        createdAt: 1,
        updatedAt: 1,
        sourceContentUnitIds: ['u-1'],
        learningObjectives: [
          {
            objectiveRef: 'obj-quotient',
            snapshot: { statement: 'احسب ناتج القسمة بدقة' },
            capturedAt: 1,
          },
        ],
        content: {
          type: 'slide',
          contentRole: 'explanation',
          contentKind: 'concept',
          canvas: { id: 'c1', type: 'content', elements: [], viewportSize: 1000 },
        },
        actions: [speech, preActivity],
      } as unknown as AppScene;

      const regenerate = (scene: AppScene, returnedActions: Action[]) =>
        regenerateOneScene({
          scene,
          scenes: [scene],
          stage,
          outlineSnapshot: {
            outlines: [slideOutline],
            createdAt: 1,
            updatedAt: 1,
          } as unknown as AppDocumentOutline,
          instruction: 'Clarify wording',
          teachingModel: V16,
          governed: governedV16,
          aiCallFor: () => async () => '',
          registerPolicy: null,
          refuseFallbackActions: true,
          ...(narrationOnly ? { narrationOnly: true } : {}),
          generateContent: vi.fn(dummyContent) as never,
          generateActions: vi.fn(async () => returnedActions) as never,
          now: () => 42,
        });

      // 1st regeneration drops the required activity -> blocking issue recorded.
      const first = await regenerate(preScene, [speech]);
      if (!first.ok) throw new Error(JSON.stringify(first));
      expect(first.scene.actions?.some((a) => a.type === 'activity')).toBe(false);
      expect(first.scene.generationIssues?.map((i) => i.code)).toContain(
        ACTIVITY_AUTHORITY_MISSING_CODE,
      );

      // 2nd regeneration still omits the required activity -> blocker MUST persist!
      const second = await regenerate(first.scene, [speech]);
      if (!second.ok) throw new Error(JSON.stringify(second));
      expect(second.scene.generationIssues?.map((i) => i.code) ?? []).toContain(
        ACTIVITY_AUTHORITY_MISSING_CODE,
      );

      // 3rd regeneration restores a verified required activity for the same objective -> clears!
      const third = await regenerate(second.scene, [speech, preActivity as Action]);
      if (!third.ok) throw new Error(JSON.stringify(third));
      expect(third.scene.generationIssues?.map((i) => i.code) ?? []).not.toContain(
        ACTIVITY_AUTHORITY_MISSING_CODE,
      );
    },
  );

  it('pre-existing scene with ACTIVITY_AUTHORITY_MISSING (legacy, no obligation metadata) and no activity stays blocked until a verified required task is restored', async () => {
    const legacyBlockedScene = {
      id: 's-legacy',
      stageId: STAGE_ID,
      outlineId: 'o1',
      order: 1,
      title: 'Practice',
      type: 'slide',
      createdAt: 1,
      updatedAt: 1,
      sourceContentUnitIds: ['u-1'],
      content: {
        type: 'slide',
        contentRole: 'explanation',
        contentKind: 'concept',
        canvas: { id: 'c1', type: 'content', elements: [], viewportSize: 1000 },
      },
      actions: [speech],
      generationIssues: [
        {
          code: ACTIVITY_AUTHORITY_MISSING_CODE,
          message: 'legacy persisted blocking issue without metadata',
        },
      ],
    } as unknown as AppScene;

    const stillMissing = await regenerateOneScene({
      scene: legacyBlockedScene,
      scenes: [legacyBlockedScene],
      stage,
      outlineSnapshot: {
        outlines: [slideOutline],
        createdAt: 1,
        updatedAt: 1,
      } as unknown as AppDocumentOutline,
      instruction: 'Clarify wording',
      teachingModel: V16,
      governed: governedV16,
      aiCallFor: () => async () => '',
      registerPolicy: null,
      refuseFallbackActions: true,
      narrationOnly: true,
      generateActions: vi.fn(async () => [speech]) as never,
      now: () => 42,
    });
    if (!stillMissing.ok) throw new Error(JSON.stringify(stillMissing));
    expect(stillMissing.scene.generationIssues?.map((i) => i.code) ?? []).toContain(
      ACTIVITY_AUTHORITY_MISSING_CODE,
    );

    const restoredActivity = makeActivity({
      authority: { source: 'calculation' },
      prompt: 'احسب 10 ÷ 2',
      key: { kind: 'numeric', value: '5' },
    });
    const recovered = await regenerateOneScene({
      scene: stillMissing.scene,
      scenes: [stillMissing.scene],
      stage,
      outlineSnapshot: {
        outlines: [slideOutline],
        createdAt: 1,
        updatedAt: 1,
      } as unknown as AppDocumentOutline,
      instruction: 'Restore required check',
      teachingModel: V16,
      governed: governedV16,
      aiCallFor: () => async () => '',
      registerPolicy: null,
      refuseFallbackActions: true,
      narrationOnly: true,
      generateActions: vi.fn(async () => [speech, restoredActivity as Action]) as never,
      now: () => 43,
    });
    if (!recovered.ok) throw new Error(JSON.stringify(recovered));
    expect(recovered.scene.generationIssues?.map((i) => i.code) ?? []).not.toContain(
      ACTIVITY_AUTHORITY_MISSING_CODE,
    );
  });
});

describe('Blocker 2: complete one-to-one source mapping for book-choice grading (generation & grade time)', () => {
  const bookQuestion: BindableGuideItem = {
    contentUnitId: 'u-1',
    number: 6,
    letter: null,
    display: 'س6',
    answer: { type: 'choice', value: 'B' },
    questionText: 'أي القوى التالية تعاكس الحركة؟ أ) الجاذبية ب) الاحتكاك ج) الشد د) الدفع',
  };
  const guardForChoice = {
    planOf: (id: string) =>
      id === 'o1'
        ? {
            role: 'try',
            items: [{ ...bookQuestion, label: bookQuestion.display, element: 'try_it' }],
          }
        : undefined,
    checkNarration: () => [],
    itemQuestionText: () => bookQuestion.questionText,
  } as unknown as GuideAnswerGuard;

  const fullOptionsReordered = [
    { value: 'push', label: 'الدفع' },
    { value: 'gravity', label: 'الجاذبية' },
    { value: 'friction', label: 'الاحتكاك' },
    { value: 'tension', label: 'الشد' },
  ];

  const choiceActivityOf = (
    options: Array<{ value: string; label: string }>,
    keyValue = 'friction',
  ) =>
    makeActivity({
      pattern: 'understanding_check',
      prompt: 'في السؤال س6: أي القوى التالية تعاكس الحركة؟',
      inputType: 'choice',
      options,
      key: { kind: 'choice', values: [keyValue] },
      authority: { source: 'guide_item', unitId: 'u-1', number: 6 },
    });

  const checkBoth = (
    options: Array<{ value: string; label: string }>,
    item: BindableGuideItem = bookQuestion,
    keyValue = 'friction',
  ) => {
    const act = choiceActivityOf(options, keyValue);
    const gate = activityGateFor(V16, 'PHYSICS', guardForChoice, slideOutline)!;
    const gateFindings = item === bookQuestion ? gate.check([act as Action]) : [];
    const verified = verifyActivityBinding(act, [item], { requireBinding: true });
    const scene = {
      id: 'choice-scene',
      type: 'slide',
      sourceContentUnitIds: ['u-1'],
      actions: [act],
    } as unknown as Parameters<typeof gradeActivityInScenes>[0][number];
    const graded = gradeActivityInScenes(
      [scene],
      scene.id,
      act.id,
      keyValue,
      false,
      {},
      { guideItems: [item] },
      { subjectCode: 'PHYSICS' },
    );
    return { gateFindings, verified, status: graded.result.status };
  };

  it('complete one-to-one published options can be reordered and pass both generation gate and grade time', () => {
    const res = checkBoth(fullOptionsReordered);
    expect(res.gateFindings).toEqual([]);
    expect(res.verified?.authority).toBe('teacher_guide');
    expect(res.status).toBe('correct');
  });

  it('rejects missing options (2 of 4) at both generation gate and grade time', () => {
    const res = checkBoth(fullOptionsReordered.slice(1, 3));
    expect(res.gateFindings.map((f) => f.code)).toContain('ACTIVITY_KEY_UNAUTHORITATIVE');
    expect(res.verified).toBeNull();
    expect(res.status).toBe('not_gradable');
  });

  it('rejects extra options (5 options for a 4-option source) at both generation gate and grade time', () => {
    const res = checkBoth([...fullOptionsReordered, { value: 'extra', label: 'الطفو' }]);
    expect(res.gateFindings.map((f) => f.code)).toContain('ACTIVITY_KEY_UNAUTHORITATIVE');
    expect(res.verified).toBeNull();
    expect(res.status).toBe('not_gradable');
  });

  it('rejects duplicate option texts at both generation gate and grade time', () => {
    const res = checkBoth([
      { value: 'o1', label: 'الجاذبية' },
      { value: 'friction', label: 'الاحتكاك' },
      { value: 'o3', label: 'الشد' },
      { value: 'o4', label: 'الجاذبية' },
    ]);
    expect(res.gateFindings.map((f) => f.code)).toContain('ACTIVITY_KEY_UNAUTHORITATIVE');
    expect(res.verified).toBeNull();
    expect(res.status).toBe('not_gradable');
  });

  it('rejects invented distractors (4 options with one swapped for an invented one) at both generation gate and grade time', () => {
    const res = checkBoth([
      ...fullOptionsReordered.slice(0, 3),
      { value: 'temperature', label: 'درجة الحرارة' },
    ]);
    expect(res.gateFindings.map((f) => f.code)).toContain('ACTIVITY_KEY_UNAUTHORITATIVE');
    expect(res.verified).toBeNull();
    expect(res.status).toBe('not_gradable');
  });

  it('rejects a key pointing to the wrong option even when all 4 source options are present', () => {
    const res = checkBoth(fullOptionsReordered, bookQuestion, 'gravity');
    expect(res.gateFindings.map((f) => f.code)).toContain('ACTIVITY_KEY_UNAUTHORITATIVE');
    expect(res.verified).toBeNull();
    expect(res.status).toBe('not_gradable');
  });

  it('rejects ambiguous source option mappings (duplicate trusted option text)', () => {
    const ambiguousItem: BindableGuideItem = {
      ...bookQuestion,
      questionText: 'أي القوى تعاكس الحركة؟ أ) الاحتكاك ب) الاحتكاك ج) الشد د) الدفع',
    };
    const res = checkBoth(fullOptionsReordered, ambiguousItem);
    expect(res.verified).toBeNull();
    expect(res.status).toBe('not_gradable');
  });

  it('fails closed when trusted source options are missing (letter-only)', () => {
    const letterOnly: BindableGuideItem = {
      ...bookQuestion,
      questionText: 'أي القوى التالية تعاكس الحركة؟',
    };
    const res = checkBoth(fullOptionsReordered, letterOnly);
    expect(res.verified).toBeNull();
    expect(res.status).toBe('not_gradable');
  });
});

describe('Blocker 3: derived insertion payoff obligations across regeneration and lifecycle rechecks', () => {
  const PLAN: SceneOutline[] = [
    {
      id: 'p1',
      type: 'slide',
      order: 1,
      title: 'Opening',
      description: 'Open. [open Q1: why does the ball slow down?]',
      keyPoints: ['friction'],
    },
    {
      id: 'p2',
      type: 'slide',
      order: 2,
      title: 'Resolution',
      description: 'Resolve. [resolve Q1]',
      keyPoints: ['friction opposes motion'],
    },
  ] as unknown as SceneOutline[];

  const insertedOutline = {
    id: 'ins_untagged',
    type: 'slide',
    order: 2,
    title: 'Friction again',
    description: 'Explain why surfaces resist motion.',
    keyPoints: ['friction opposes surface motion'],
    slideType: 'content',
    contentRole: 'explanation',
    contentKind: 'concept',
    teachingStage: { key: 'explain', flowIndex: 1 },
    sourceContentUnitIds: ['u1'],
  } as unknown as SceneOutline;

  const insertMissingPayoff = async () => {
    const result = await insertOneScene({
      outline: insertedOutline,
      newSceneId: 'scene_new',
      scenes: [makeSlideScene('s1', STAGE_ID, 1), makeSlideScene('s2', STAGE_ID, 2)],
      stage,
      eligibleImages: [],
      aiCallFor: () => async () => '',
      registerPolicy: null,
      governed: governedV16,
      teachingModel: V16,
      planOutlines: PLAN,
      generateContent: vi.fn(dummyContent) as never,
      generateActions: vi.fn(async () => [
        { id: 'a1', type: 'speech', text: 'Welcome to this physics lesson today.' },
      ]) as never,
      now: () => 42,
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.scene;
  };

  it.each([
    ['narration-only', true],
    ['full-slide', false],
  ])(
    '%s regeneration keeps the derived payoff mark under D2 policy when payoff is still absent, and clears once delivered',
    async (_, narrationOnly) => {
      const inserted = await insertMissingPayoff();
      expect(inserted.generationIssues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: INTENT_DROPPED,
            intentIds: expect.arrayContaining(['PAYOFF_1']),
          }),
        ]),
      );

      // Even if the inserted outline is absent from outlineSnapshot (D-6 minted ins_*),
      // lifecycle rechecks keep the block while payoff is absent and clear when edited in.
      const snapshotWithOutline = {
        outlines: [PLAN[0]!, insertedOutline, PLAN[1]!],
        createdAt: 1,
        updatedAt: 1,
      } as unknown as AppDocumentOutline;
      const snapshotWithoutInsertedOutline = {
        outlines: PLAN,
        createdAt: 1,
        updatedAt: 1,
      } as unknown as AppDocumentOutline;

      expect(slidesNeedingRegeneration([inserted], snapshotWithOutline.outlines)).toHaveLength(1);
      expect(
        slidesNeedingRegeneration([inserted], snapshotWithoutInsertedOutline.outlines),
      ).toHaveLength(1);

      // Manual edit delivering the payoff clears the live mark in lifecycle rechecks!
      const manuallyFixed = {
        ...inserted,
        actions: [
          {
            id: 'a-edit',
            type: 'speech',
            text: 'Friction opposes surface motion between objects.',
          },
        ],
      } as unknown as AppScene;
      expect(slidesNeedingRegeneration([manuallyFixed], snapshotWithOutline.outlines)).toEqual([]);
      expect(
        withLiveIntentMarks([manuallyFixed], snapshotWithoutInsertedOutline.outlines)[0]!
          .generationIssues ?? [],
      ).toEqual([]);

      // Regeneration still omitting the payoff preserves the intent mark under D2 policy
      // (INTENT_DROPPED_AFTER_FIX after the already-marked slide's regeneration).
      const stillMissing = await regenerateOneScene({
        scene: inserted,
        scenes: [inserted],
        stage,
        outlineSnapshot: snapshotWithoutInsertedOutline,
        instruction: 'Clarify the explanation',
        teachingModel: V16,
        governed: governedV16,
        aiCallFor: () => async () => '',
        registerPolicy: null,
        refuseFallbackActions: true,
        ...(narrationOnly ? { narrationOnly: true } : {}),
        generateContent: vi.fn(dummyContent) as never,
        generateActions: vi.fn(async () => [
          { id: 'still-irrelevant', type: 'speech', text: 'Welcome to this physics lesson again.' },
        ]) as never,
        now: () => 43,
      });
      if (!stillMissing.ok) throw new Error(JSON.stringify(stillMissing));
      const afterCodes = stillMissing.scene.generationIssues?.map((i) => i.code) ?? [];
      expect(afterCodes).toContain(INTENT_DROPPED_AFTER_FIX);

      // Recovery regeneration delivering the payoff clears the intent mark completely!
      const recovered = await regenerateOneScene({
        scene: stillMissing.scene,
        scenes: [stillMissing.scene],
        stage,
        outlineSnapshot: snapshotWithoutInsertedOutline,
        instruction: 'Deliver the planned friction payoff',
        teachingModel: V16,
        governed: governedV16,
        aiCallFor: () => async () => '',
        registerPolicy: null,
        refuseFallbackActions: true,
        ...(narrationOnly ? { narrationOnly: true } : {}),
        generateContent: vi.fn(dummyContent) as never,
        generateActions: vi.fn(async () => [
          {
            id: 'delivered',
            type: 'speech',
            text: 'Friction opposes surface motion whenever two objects rub together.',
          },
        ]) as never,
        now: () => 44,
      });
      if (!recovered.ok) throw new Error(JSON.stringify(recovered));
      expect(
        (recovered.scene.generationIssues ?? []).filter(
          (i) => i.code === INTENT_DROPPED || i.code === INTENT_DROPPED_AFTER_FIX,
        ),
      ).toEqual([]);
    },
  );
});
