/**
 * GTP Fix Plan V1.1 — P4 Academic Authority and Required Teaching Intent
 * (GT-05, GT-07, V11-02; g5.v16 only, g5.v15 unchanged).
 *
 * Covers:
 * 1. V11-02 / C-R: required assessment continuity across authority repair (`settleActivityGate`),
 *    mixed-failure stripping, regeneration (`regenerateOneScene`), insertion (`insertOneScene`),
 *    and agent `generate_actions`. Dropping or retyping a required `independent_application`
 *    must remain blocking (`ACTIVITY_AUTHORITY_MISSING`); optional activities may become
 *    labelled ungraded practice; a valid trusted replacement clears the block.
 * 2. GT-05a: generation-time and grade-time authority use the same per-scene task scope
 *    (never widened to the entire retained guide); exact numeric guide verification reads
 *    scientific notation (`1e-7`) and exact fractions (`1/4` for `0.25`).
 * 3. GT-05c: book-choice tasks never grade from an answer letter alone; trusted option-text
 *    mappings (book/guide option text or pinned bank question evidence) verify and grade
 *    across all 5 input modalities (`numeric`, `math_expression`, `choice`, `true_false`,
 *    `free_text`).
 * 4. GT-05 / RN-44a: explicit source mathematical form (`expanded`, `factored`, `simplified`)
 *    is never dropped because a generated key conflicts; a conflicting key fails authority
 *    verification (`ACTIVITY_KEY_UNAUTHORITATIVE` / `not_gradable`).
 * 5. GT-07a / GT-07b / Payoff: inserted slides derive intent and planned-payoff obligations
 *    from surrounding plan intents and outline key points/source units; governed agent
 *    `generate_actions` checks dropped intents and required assessments on g5.v16; `[resolve Qn]`
 *    requires declarative resolution payoff, not merely re-asking the question.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';
import type { SceneOutline } from '@openmaic/generation';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import {
  ACTIVITY_AUTHORITY_MISSING_CODE,
  activityGateFor,
  gateTrimmedNarration,
  requiredAssessmentObligationsOf,
  settleActivityGate,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  taskKeyOf,
  verifyActivityBinding,
  type BindableBankQuestion,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { insertOneScene } from '@/lib/server/teaching-package/insert-one-scene';
import {
  INTENT_DROPPED,
  droppedIntentIds,
} from '@/lib/server/teaching-package/intent-preservation';
import {
  gradeActivityInScenes,
  sceneBindableGuideItemsOf,
} from '@/lib/server/teaching-package/learner-activity';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import type { AppScene } from '@/lib/types/stage';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const STAGE_ID = 'stage-p4';
const stage = {
  id: STAGE_ID,
  name: 'Stage P4',
  createdAt: 1,
  updatedAt: 1,
  language: 'ar',
  subjectCode: 'PHYSICS',
} as unknown as AppStage;

const slideOutline = {
  id: 'o1',
  type: 'slide',
  title: 'Practice',
  order: 1,
  sourceContentUnitIds: ['u-1'],
} as unknown as SceneOutline;

const guideItemU1: BindableGuideItem = {
  contentUnitId: 'u-1',
  number: 1,
  letter: 'A',
  display: '1A',
  answer: { type: 'number', value: 12, unit: 'سم' },
  questionText: 'أوجد طول ضلع المربع الذي محيطه 48 سم',
};

const guideItemU2: BindableGuideItem = {
  contentUnitId: 'u-2',
  number: 2,
  letter: 'B',
  display: '2B',
  answer: { type: 'number', value: 20, unit: 'م' },
  questionText: 'احسب المسافة المقطوعة خلال 4 ثوانٍ بسرعة 5 م/ث',
};

const guardForU1 = {
  planOf: (id: string) =>
    id === 'o1'
      ? { role: 'try', items: [{ ...guideItemU1, label: guideItemU1.display, element: 'try_it' }] }
      : undefined,
  checkNarration: () => [],
  itemQuestionText: () => guideItemU1.questionText,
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

describe('V11-02 / C-R: required assessment continuity across repair, stripping, and regeneration', () => {
  it('re-ask that drops a required independent_application assessment remains blocking', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardForU1, slideOutline)!;
    const unboundRequired = makeActivity();
    const reask = vi.fn<(correction: string) => Promise<Action[]>>(async () => [speech]);
    const missing: unknown[] = [];

    await settleActivityGate(gate, [speech, unboundRequired as Action], reask, {
      onAuthorityMissing: (findings) => void missing.push(...findings),
    });

    expect(reask).toHaveBeenCalledTimes(1);
    expect(reask.mock.calls[0]?.[0]).not.toContain('fix or leave them out');
    expect(missing.length).toBeGreaterThan(0);
  });

  it('re-ask that retypes a required independent_application to an optional pattern remains blocking', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardForU1, slideOutline)!;
    const unboundRequired = makeActivity();
    const retypedOptional = makeActivity({
      pattern: 'understanding_check',
      authority: { source: 'guide_item', item: '1A' },
    });
    const reask = vi.fn(async () => [speech, retypedOptional as Action]);
    const missing: unknown[] = [];

    await settleActivityGate(gate, [speech, unboundRequired as Action], reask, {
      onAuthorityMissing: (findings) => void missing.push(...findings),
    });

    expect(reask).toHaveBeenCalledTimes(1);
    expect(missing.length).toBeGreaterThan(0);
  });

  it('mixed failure (leak + missing authority) on a required assessment stays blocking after strip', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardForU1, slideOutline)!;
    const leakingRequired = makeActivity({ prompt: 'الجواب 12 سم، اكتبه' });
    const reask = vi.fn(async () => [speech, leakingRequired as Action]);
    const missing: unknown[] = [];

    await settleActivityGate(
      gate,
      [speech, leakingRequired as Action],
      reask,
      { onAuthorityMissing: (findings) => void missing.push(...findings) },
      { reask: false },
    );

    expect(missing.length).toBeGreaterThan(0);
  });

  it('re-ask that replaces a required assessment with a valid trusted independent_application passes clean', async () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardForU1, slideOutline)!;
    const unboundRequired = makeActivity();
    const validReplacement = makeActivity({
      authority: { source: 'guide_item', item: '1A' },
    });
    const reask = vi.fn(async () => [speech, validReplacement as Action]);
    const missing: unknown[] = [];

    const out = await settleActivityGate(gate, [speech, unboundRequired as Action], reask, {
      onAuthorityMissing: (findings) => void missing.push(...findings),
    });

    expect(missing).toEqual([]);
    expect((out[1] as ActivityAction).pattern).toBe('independent_application');
    expect((out[1] as ActivityAction).authority).toMatchObject({ source: 'guide_item' });
  });

  it('regenerateOneScene dropping a pre-existing required independent_application keeps blocking ACTIVITY_AUTHORITY_MISSING', async () => {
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
      content: {
        type: 'slide',
        contentRole: 'explanation',
        contentKind: 'concept',
        canvas: { id: 'c1', type: 'content', elements: [], viewportSize: 1000 },
      },
      actions: [speech, preActivity],
    } as unknown as AppScene;

    const result = await regenerateOneScene({
      scene: preScene,
      scenes: [preScene],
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

    if (!result.ok) throw new Error(JSON.stringify(result));
    expect((result.scene.generationIssues ?? []).map((i) => i.code)).toContain(
      ACTIVITY_AUTHORITY_MISSING_CODE,
    );
  });
});

describe('GT-05a / GT-05c / RN-44a: scoped authority, exact numerics, form preservation, and book/bank choice', () => {
  it('GT-05a: grade-time authority enforces per-scene unit scope and rejects items from another scene unit', () => {
    const forgedFromU2 = makeActivity({
      pattern: 'understanding_check',
      prompt: 'حل السؤال 2B: احسب المسافة',
      key: { kind: 'numeric', value: '20', unit: 'م' },
      authority: { source: 'guide_item', unitId: 'u-2', number: 2, letter: 'B' },
    });
    const sceneOnU1 = {
      id: 'scene-u1',
      type: 'slide',
      title: 'U1 only',
      sourceContentUnitIds: ['u-1'],
      content: { type: 'slide', canvas: { elements: [{ id: 'e1', type: 'text' }] } },
      actions: [speech, forgedFromU2],
    };

    const graded = gradeActivityInScenes(
      [sceneOnU1] as never,
      'scene-u1',
      'act-1',
      '20 م',
      false,
      {},
      { guideItems: [guideItemU1, guideItemU2] },
    );
    expect(graded.result.status).toBe('not_gradable');
  });

  it('GT-05a: exact numeric guide verification accepts scientific notation (1e-7) and exact fractions (1/4 for 0.25)', () => {
    const sciItem: BindableGuideItem = {
      contentUnitId: 'u-1',
      number: 3,
      letter: null,
      display: 'س3',
      answer: { type: 'number', value: 1e-7 },
      questionText: 'ما تركيز أيون الهيدروجين في الماء النقي؟',
    };
    const sciActivity = makeActivity({
      pattern: 'understanding_check',
      prompt: 'في السؤال س3: ما تركيز أيون الهيدروجين؟',
      key: { kind: 'numeric', value: '1e-7' },
      authority: { source: 'guide_item', unitId: 'u-1', number: 3 },
    });
    expect(verifyActivityBinding(sciActivity, [sciItem])?.authority).toBe('teacher_guide');

    const fracItem: BindableGuideItem = {
      contentUnitId: 'u-1',
      number: 4,
      letter: null,
      display: 'س4',
      answer: { type: 'number', value: 0.25 },
      questionText: 'احسب ربع الكتلة',
    };
    const fracActivity = makeActivity({
      pattern: 'understanding_check',
      prompt: 'في السؤال س4: احسب ربع الكتلة',
      key: { kind: 'numeric', value: '1/4' },
      authority: { source: 'guide_item', unitId: 'u-1', number: 4 },
    });
    expect(verifyActivityBinding(fracActivity, [fracItem])?.authority).toBe('teacher_guide');
  });

  it('GT-05 / RN-44a: stated expression form is never dropped when generated key conflicts; conflicting key is rejected', () => {
    const expandItem: BindableGuideItem = {
      contentUnitId: 'u-1',
      number: 5,
      letter: null,
      display: 'س5',
      answer: { type: 'text', value: '(x+1)(x+2)' },
      questionText: 'فكّ الأقواس: (x+1)(x+2)',
    };
    const conflictingActivity = makeActivity({
      pattern: 'understanding_check',
      prompt: 'في السؤال س5: فكّ الأقواس (x+1)(x+2)',
      inputType: 'math_expression',
      key: { kind: 'math_expression', expression: '(x+1)(x+2)' },
      authority: { source: 'guide_item', unitId: 'u-1', number: 5 },
    });

    // taskKeyOf preserves the source-requested form even when the key conflicts.
    const task = taskKeyOf(conflictingActivity, {
      item: expandItem,
      binding: { source: 'guide_item', unitId: 'u-1', number: 5 },
    });
    expect((task.key as { form?: string }).form).toBe('expanded');

    // verifyActivityBinding rejects a key that conflicts with its own source-requested form.
    expect(verifyActivityBinding(conflictingActivity, [expandItem])).toBeNull();

    // Grade time must not silently loosen form requirements to grade non-conforming answers correct.
    const scenes = [
      {
        id: 'scene-1',
        type: 'slide',
        sourceContentUnitIds: ['u-1'],
        actions: [conflictingActivity],
      },
    ];
    const graded = gradeActivityInScenes(
      scenes as never,
      'scene-1',
      'act-1',
      '(x+1)(x+2)',
      false,
      {},
      { guideItems: [expandItem] },
    );
    expect(graded.result.status).toBe('not_gradable');
  });

  it('GT-05c: book-choice never grades from a letter alone, but verifies when trusted option-text mapping exists (guide or pinned bank)', () => {
    const letterOnlyItem: BindableGuideItem = {
      contentUnitId: 'u-1',
      number: 6,
      letter: null,
      display: 'س6',
      answer: { type: 'choice', value: 'B' },
      questionText: 'أي القوى التالية تعاكس الحركة؟',
    };
    const choiceActivity = makeActivity({
      pattern: 'understanding_check',
      prompt: 'في السؤال س6: أي القوى التالية تعاكس الحركة؟',
      inputType: 'choice',
      options: [
        { value: 'A', label: 'الجاذبية' },
        { value: 'B', label: 'الاحتكاك' },
        { value: 'C', label: 'الشد' },
        { value: 'D', label: 'الدفع' },
      ],
      key: { kind: 'choice', values: ['B'] },
      authority: { source: 'guide_item', unitId: 'u-1', number: 6 },
    });

    // Letter-only guide choice with no trusted option texts -> fail closed.
    expect(verifyActivityBinding(choiceActivity, [letterOnlyItem])).toBeNull();

    // Book question text with printed labeled options -> complete 1-to-1 option-text mapping verifies!
    const mappedBookItem: BindableGuideItem = {
      ...letterOnlyItem,
      questionText: 'أي القوى التالية تعاكس الحركة؟ أ) الجاذبية ب) الاحتكاك ج) الشد د) الدفع',
    };
    const verifiedGuideChoice = verifyActivityBinding(choiceActivity, [mappedBookItem]);
    expect(verifiedGuideChoice?.authority).toBe('teacher_guide');

    // Missing published distractors (only 2 of 4 options) must fail closed!
    const incompleteOptionsActivity = makeActivity({
      ...choiceActivity,
      options: [
        { value: 'A', label: 'الجاذبية' },
        { value: 'B', label: 'الاحتكاك' },
      ],
    });
    expect(verifyActivityBinding(incompleteOptionsActivity, [mappedBookItem])).toBeNull();

    // Swapping option labels while keeping letter 'B' must fail closed (never letter-only)!
    const swappedLabelsActivity = makeActivity({
      ...choiceActivity,
      options: [
        { value: 'A', label: 'الاحتكاك' },
        { value: 'B', label: 'الجاذبية' },
        { value: 'C', label: 'الشد' },
        { value: 'D', label: 'الدفع' },
      ],
      key: { kind: 'choice', values: ['B'] },
    });
    expect(verifyActivityBinding(swappedLabelsActivity, [mappedBookItem])).toBeNull();

    // Pinned bank question with complete trusted option-text mapping verifies and grades accurately.
    const bankItem: BindableBankQuestion = {
      questionId: 77,
      rowVersion: 3,
      prompt: 'أي القوى التالية تعاكس الحركة؟',
      kind: 'choice',
      answer: { type: 'choice', value: 'B' },
      options: [
        { letter: 'A', label: 'الجاذبية', isCorrect: false },
        { letter: 'B', label: 'الاحتكاك', isCorrect: true },
        { letter: 'C', label: 'الشد', isCorrect: false },
        { letter: 'D', label: 'الدفع', isCorrect: false },
      ],
    };
    const bankChoiceActivity = makeActivity({
      ...choiceActivity,
      authority: { source: 'bank', questionId: 77, rowVersion: 3 },
    });
    expect(
      verifyActivityBinding(bankChoiceActivity, [], { bankItems: [bankItem], requireBinding: true })
        ?.authority,
    ).toBe('teacher_guide');
    // Stale rowVersion fails closed.
    expect(
      verifyActivityBinding(
        makeActivity({
          ...bankChoiceActivity,
          authority: { source: 'bank', questionId: 77, rowVersion: 2 },
        }),
        [],
        { bankItems: [bankItem], requireBinding: true },
      ),
    ).toBeNull();
  });
});

describe('GT-07: insertion intent derivation and declarative payoff protection', () => {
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

  it('GT-07 payoff: a [resolve Q1] slide that only re-asks the unanswered question is flagged as dropped', () => {
    const before = 'Now we know why the ball slows down: friction opposes its motion.';
    const onlyReasked = 'Why does the ball slow down?';
    expect(droppedIntentIds(PLAN, 'p2', before, onlyReasked)).toEqual(['Q1']);

    const resolvedDeclaratively = 'The ball slows down because friction opposes motion.';
    expect(droppedIntentIds(PLAN, 'p2', before, resolvedDeclaratively)).toEqual([]);
  });

  it('GT-07a: an untagged inserted outline derives obligations from surrounding plan intents and outline key points', async () => {
    const result = await insertOneScene({
      outline: {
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
      } as unknown as SceneOutline,
      newSceneId: 'scene_new',
      scenes: [makeSlideScene('s1', STAGE_ID, 1), makeSlideScene('s2', STAGE_ID, 2)],
      stage,
      eligibleImages: [],
      aiCallFor: () => async () => '',
      registerPolicy: null,
      governed: governedV16,
      teachingModel: V16,
      planOutlines: PLAN,
      generateContent: vi.fn(async () => ({
        elements: [
          {
            id: 'text-1',
            type: 'text',
            content: '<p>Force</p>',
            left: 10,
            top: 10,
            width: 300,
            height: 50,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#111111',
          },
        ],
      })) as never,
      generateActions: vi.fn(async () => [
        { id: 'a1', type: 'speech', text: 'Welcome to this physics lesson today.' },
      ]) as never,
      now: () => 42,
    });

    if (!result.ok) throw new Error(JSON.stringify(result));
    expect((result.scene.generationIssues ?? []).map((i) => i.code)).toContain(INTENT_DROPPED);
  });

  it('GT-07a: an untagged inserted outline whose narration voices its derived intent and key-point payoff passes clean', async () => {
    const result = await insertOneScene({
      outline: {
        id: 'ins_untagged_ok',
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
      } as unknown as SceneOutline,
      newSceneId: 'scene_new_ok',
      scenes: [makeSlideScene('s1', STAGE_ID, 1), makeSlideScene('s2', STAGE_ID, 2)],
      stage,
      eligibleImages: [],
      aiCallFor: () => async () => '',
      registerPolicy: null,
      governed: governedV16,
      teachingModel: V16,
      planOutlines: PLAN,
      generateContent: vi.fn(async () => ({
        elements: [
          {
            id: 'text-1',
            type: 'text',
            content: '<p>Friction</p>',
            left: 10,
            top: 10,
            width: 300,
            height: 50,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#111111',
          },
        ],
      })) as never,
      generateActions: vi.fn(async () => [
        {
          id: 'a1',
          type: 'speech',
          text: 'The ball slows down because friction opposes surface motion.',
        },
      ]) as never,
      now: () => 42,
    });

    if (!result.ok) throw new Error(JSON.stringify(result));
    expect((result.scene.generationIssues ?? []).map((i) => i.code)).not.toContain(INTENT_DROPPED);
  });

  it('GT-07a: an untagged inserted outline with trivial keyPoints still derives surrounding open plan Q1 via scene outlineId', async () => {
    const linkedScenes = [
      { ...makeSlideScene('s1', STAGE_ID, 1), outlineId: 'p1' } as unknown as AppScene,
      { ...makeSlideScene('s2', STAGE_ID, 2), outlineId: 'p2' } as unknown as AppScene,
    ];
    const result = await insertOneScene({
      outline: {
        id: 'ins_plan_linked',
        type: 'slide',
        order: 2,
        title: 'Friction again',
        description: 'brief',
        keyPoints: ['a'],
        slideType: 'content',
        contentRole: 'explanation',
        contentKind: 'concept',
        teachingStage: { key: 'explain', flowIndex: 1 },
        sourceContentUnitIds: ['u1'],
      } as unknown as SceneOutline,
      newSceneId: 'scene_plan_linked',
      scenes: linkedScenes,
      stage,
      eligibleImages: [],
      aiCallFor: () => async () => '',
      registerPolicy: null,
      governed: governedV16,
      teachingModel: V16,
      planOutlines: PLAN,
      generateContent: vi.fn(async () => ({
        elements: [
          {
            id: 'text-1',
            type: 'text',
            content: '<p>Force</p>',
            left: 10,
            top: 10,
            width: 300,
            height: 50,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#111111',
          },
        ],
      })) as never,
      generateActions: vi.fn(async () => [
        { id: 'a1', type: 'speech', text: 'Friction is a force between surfaces.' },
      ]) as never,
      now: () => 42,
    });

    if (!result.ok) throw new Error(JSON.stringify(result));
    const intentIssue = (result.scene.generationIssues ?? []).find(
      (issue) => issue.code === INTENT_DROPPED,
    ) as { code: string; intentIds?: string[] } | undefined;
    expect(intentIssue?.code).toBe(INTENT_DROPPED);
    expect(intentIssue?.intentIds).toContain('Q1');
  });
});

describe('P4 coverage: all 5 input modalities, trim continuity, and sceneBindableGuideItemsOf scope', () => {
  it('verifies and grades all 5 input modalities (numeric, math_expression, choice, true_false, free_text) within authorized scene scope', () => {
    const items: BindableGuideItem[] = [
      guideItemU1,
      {
        contentUnitId: 'u-1',
        number: 2,
        letter: null,
        display: 'س2',
        answer: { type: 'text', value: 'x^2+3x+2' },
        questionText: 'فكّ الأقواس: (x+1)(x+2)',
      },
      {
        contentUnitId: 'u-1',
        number: 3,
        letter: null,
        display: 'س3',
        answer: { type: 'choice', value: 'B' },
        questionText: 'أي القوى التالية تعاكس الحركة؟ أ) الجاذبية ب) الاحتكاك ج) الشد د) الدفع',
      },
      {
        contentUnitId: 'u-1',
        number: 4,
        letter: null,
        display: 'س4',
        answer: { type: 'bool', value: true },
        questionText: 'الاحتكاك يقاوم حركة الأجسام المتلامسة',
      },
      {
        contentUnitId: 'u-1',
        number: 5,
        letter: null,
        display: 'س5',
        modelAnswer: {
          kind: 'possible',
          text: 'تتحول الطاقة الحركية إلى طاقة حرارية بسبب الاحتكاك',
        },
        questionText: 'فسّر لماذا يسخن السطح عند احتكاك جسمين',
      },
    ];

    const activities: ActivityAction[] = [
      makeActivity({
        id: 'act-num',
        pattern: 'understanding_check',
        prompt: 'حل السؤال 1A: ما طول الضلع؟',
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value: '12', unit: 'سم' },
        authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
      }),
      makeActivity({
        id: 'act-expr',
        pattern: 'understanding_check',
        prompt: 'في السؤال س2: فكّ الأقواس (x+1)(x+2)',
        inputType: 'math_expression',
        evaluation: 'deterministic',
        key: { kind: 'math_expression', expression: 'x^2+3x+2' },
        authority: { source: 'guide_item', unitId: 'u-1', number: 2 },
      }),
      makeActivity({
        id: 'act-choice',
        pattern: 'understanding_check',
        prompt: 'في السؤال س3: أي القوى تعاكس الحركة؟',
        inputType: 'choice',
        evaluation: 'deterministic',
        options: [
          { value: 'A', label: 'الجاذبية' },
          { value: 'B', label: 'الاحتكاك' },
          { value: 'C', label: 'الشد' },
          { value: 'D', label: 'الدفع' },
        ],
        key: { kind: 'choice', values: ['B'] },
        authority: { source: 'guide_item', unitId: 'u-1', number: 3 },
      }),
      makeActivity({
        id: 'act-tf',
        pattern: 'understanding_check',
        prompt: 'الاحتكاك يقاوم حركة الأجسام المتلامسة',
        inputType: 'true_false',
        evaluation: 'deterministic',
        key: { kind: 'true_false', value: true },
        authority: { source: 'guide_item', unitId: 'u-1', number: 4 },
      }),
      makeActivity({
        id: 'act-open',
        pattern: 'independent_application',
        prompt: 'فسّر لماذا يسخن السطح عند احتكاك جسمين',
        inputType: 'free_text',
        evaluation: 'graded',
        key: undefined,
        authority: { source: 'guide_item', unitId: 'u-1', number: 5 },
      }),
    ];

    const scene = {
      id: 'scene-5mod',
      type: 'slide',
      title: 'All 5 modalities',
      sourceContentUnitIds: ['u-1'],
      content: { type: 'slide', canvas: { elements: [{ id: 'e1', type: 'text' }] } },
      actions: [speech, ...activities],
    };

    expect(
      gradeActivityInScenes(
        [scene] as never,
        'scene-5mod',
        'act-num',
        '12 سم',
        false,
        {},
        { guideItems: items },
      ).result.status,
    ).toBe('correct');
    expect(
      gradeActivityInScenes(
        [scene] as never,
        'scene-5mod',
        'act-expr',
        'x^2+3x+2',
        false,
        {},
        { guideItems: items },
      ).result.status,
    ).toBe('correct');
    // Unexpanded form of the same expression must be rejected as FORM!
    expect(
      gradeActivityInScenes(
        [scene] as never,
        'scene-5mod',
        'act-expr',
        '(x+1)(x+2)',
        false,
        {},
        { guideItems: items },
      ).result,
    ).toMatchObject({ status: 'incorrect', code: 'FORM' });
    expect(
      gradeActivityInScenes(
        [scene] as never,
        'scene-5mod',
        'act-choice',
        'B',
        false,
        {},
        { guideItems: items },
      ).result.status,
    ).toBe('correct');
    expect(
      gradeActivityInScenes(
        [scene] as never,
        'scene-5mod',
        'act-tf',
        'true',
        false,
        {},
        { guideItems: items },
      ).result.status,
    ).toBe('correct');
    const open = gradeActivityInScenes(
      [scene] as never,
      'scene-5mod',
      'act-open',
      'تتحول الطاقة الحركية إلى حرارة',
      false,
      {},
      { guideItems: items },
    );
    expect(open.result.status).toBe('pending_review');
    expect(open.gradingContext?.modelAnswer).toContain('طاقة حرارية');
  });

  it('gateTrimmedNarration refuses a trim that drops a pre-existing required independent_application', () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardForU1, slideOutline)!;
    const preRequired = requiredAssessmentObligationsOf([
      speech,
      makeActivity({ authority: { source: 'guide_item', item: '1A' } }) as Action,
    ]);
    const trimmedDroppingRequired = gateTrimmedNarration(gate, [speech], {
      requiredObligations: preRequired,
    });
    expect(trimmedDroppingRequired.actions).toBeNull();
  });

  it('sceneBindableGuideItemsOf fails closed (empty) when a scene has no matching outline plan and empty sourceContentUnitIds', () => {
    const empty = sceneBindableGuideItemsOf({
      teachingModel: V16,
      guideSource: undefined,
      language: 'ar',
      outlines: [],
      scene: { id: 's-empty', sourceContentUnitIds: [] },
    });
    expect(empty).toBeUndefined();
  });
});
