/**
 * GT-07 (audit PA-01 / PA-02 / VIX-10): every governed generation path of the development
 * Teaching Model (g5.v16) hands its writers the same governed context full generation
 * does, asserted on the inputs the real callers pass (spies at the writer boundary, no
 * model call): quiz regeneration (Flow position, which selects the typed-answer block and
 * strips intent tags, and the source boundary; the plan's live intents for its narration),
 * slide regeneration, insertion (Flow on the canvas writer, the chosen units as source),
 * the trim (a dropped tagged question or thread is not kept), and the plan's intent
 * diagnostics as run plan warnings. Pinned g5.v15 keeps today's inputs exactly.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SceneOutline } from '@openmaic/generation';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import {
  insertOneScene,
  type InsertOneSceneInput,
} from '@/lib/server/teaching-package/insert-one-scene';
import { isAdvisorySceneIssue } from '@/lib/server/teaching-package/definition-verbatim-guard';
import {
  droppedIntentIds,
  intentDroppedIssue,
  intentPlanWarnings,
} from '@/lib/server/teaching-package/intent-preservation';
import { runLessonBudgetNarrationTrimPass } from '@/lib/server/teaching-package/lesson-budget';
import { slidesNeedingRegeneration } from '@/lib/server/teaching-package/lifecycle';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import type { AppScene } from '@/lib/types/stage';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const STAGE = 'stage-gt07';
const stage = {
  id: STAGE,
  name: 'Stage',
  createdAt: 1,
  updatedAt: 1,
  language: 'ar',
  subjectCode: 'PHYSICS',
} as unknown as AppStage;

const FLOW = (version: string) => ({
  teachingModelKey: 'g5',
  teachingModelVersion: version,
  stageKey: 'outcome_check_understanding',
  flowIndex: 2,
  instructions: 'Check the idea.',
});
const governed = (version: string) => ({
  flowContext: FLOW(version) as never,
  resolvedSkills: [],
  teachingModel: { key: 'g5', version },
});

/** One lesson context for every path: q1 opens a question, q3 (the quiz) is its check. */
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
    title: 'Friction',
    description: 'Explain friction. [thread T1: the rolling ball]',
    keyPoints: ['friction opposes motion'],
    sourceContentUnitIds: ['u1'],
    slideType: 'content',
    contentRole: 'explanation',
    contentKind: 'concept',
  },
  {
    id: 'p3',
    type: 'quiz',
    order: 3,
    title: 'Check',
    description: 'Check friction. [resolve Q1]',
    keyPoints: ['friction'],
    sourceContentUnitIds: ['u1'],
    quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['numeric'] },
  },
] as unknown as SceneOutline[];
const SOURCE = [{ id: 'u1', contentRevisionId: '1', text: 'Friction opposes motion.' }];

const snapshot = {
  outlines: PLAN,
  createdAt: 1,
  updatedAt: 1,
} as unknown as AppDocumentOutline;

function scenes(): AppScene[] {
  return PLAN.map((outline, index) => ({
    id: `s${index + 1}`,
    stageId: STAGE,
    outlineId: outline.id,
    order: index + 1,
    title: outline.title,
    type: outline.type,
    createdAt: 1,
    updatedAt: 1,
    content:
      outline.type === 'quiz'
        ? { type: 'quiz', questions: [{ id: 'q1', type: 'single', question: 'old' }] }
        : {
            type: 'slide',
            ...(outline.contentRole
              ? { contentRole: outline.contentRole, contentKind: outline.contentKind }
              : {}),
            canvas: { id: `c${index}`, type: 'content', elements: [], viewportSize: 1000 },
          },
    actions: [{ id: `a${index}`, type: 'speech', text: `narration ${index + 1}` }],
    sourceContentUnitIds: outline.sourceContentUnitIds,
  })) as unknown as AppScene[];
}

const QUIZ = {
  questions: [
    {
      id: 'q1',
      type: 'single',
      question: 'Which force opposes motion?',
      options: [
        { label: 'friction', value: 'A' },
        { label: 'gravity', value: 'B' },
      ],
      answer: ['A'],
    },
  ],
};

async function regenerateQuiz(version: string) {
  const generateContent = vi.fn(async () => QUIZ);
  const generateActions = vi.fn(async () => [
    { id: 'n1', type: 'speech', text: 'A governed quiz narration.' },
  ]);
  const all = scenes();
  const result = await regenerateOneScene({
    scene: all[2]!,
    scenes: all,
    stage,
    outlineSnapshot: snapshot,
    instruction: 'Rewrite the check',
    teachingModel: { key: 'g5', version },
    governed: governed(version),
    sourceUnits: SOURCE,
    aiCallFor: () => async () => '',
    registerPolicy: null,
    refuseFallbackActions: true,
    generateContent: generateContent as never,
    generateActions: generateActions as never,
    now: () => 42,
  });
  const at = (spy: { mock: { calls: unknown[][] } }, index: number) =>
    spy.mock.calls.map((call) => call[index] as Record<string, unknown>);
  return { result, content: at(generateContent, 2), actions: at(generateActions, 3) };
}

describe('GT-07 quiz regeneration: the governed quiz context of full generation', () => {
  it('g5.v16: the quiz writer gets the Flow position and the cited source; the narration the plan’s live intents', async () => {
    const { result, content, actions } = await regenerateQuiz('g5.v16');
    expect(result.ok).toBe(true);
    expect(content).toHaveLength(1);
    expect(content[0]!.flowContext).toEqual(FLOW('g5.v16'));
    expect(content[0]!.sourceUnits).toEqual(SOURCE);
    expect(actions.length).toBeGreaterThan(0);
    for (const options of actions) {
      expect(options.flowContext).toEqual(FLOW('g5.v16'));
      expect((options.ctx as { liveIntents?: unknown }).liveIntents).toEqual({
        open: [{ id: 'Q1', label: 'why does the ball slow down?', openedOnPage: 1 }],
        resolvesHere: ['Q1'],
        threadsHere: [],
      });
    }
  });

  it('g5.v15 (pinned): the quiz writer and narration keep today’s inputs', async () => {
    const { result, content, actions } = await regenerateQuiz('g5.v15');
    expect(result.ok).toBe(true);
    expect(content[0]).not.toHaveProperty('flowContext');
    expect(content[0]).not.toHaveProperty('sourceUnits');
    for (const options of actions) {
      expect(options.ctx).toEqual({
        pageIndex: 3,
        totalPages: 3,
        allTitles: ['Opening', 'Friction', 'Check'],
        previousSpeeches: ['narration 2'],
      });
    }
  });
});

describe('GT-07 slide regeneration: the same lesson context on the slide path', () => {
  async function regenerateSlide(version: string) {
    const generateContent = vi.fn(async () => ({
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
    }));
    const generateActions = vi.fn(async () => [
      { id: 'n1', type: 'speech', text: 'Friction opposes the rolling ball.' },
    ]);
    const all = scenes();
    const result = await regenerateOneScene({
      scene: all[1]!,
      scenes: all,
      stage,
      outlineSnapshot: snapshot,
      instruction: 'Rewrite the slide',
      teachingModel: { key: 'g5', version },
      governed: governed(version),
      sourceUnits: SOURCE,
      aiCallFor: () => async () => '',
      registerPolicy: null,
      refuseFallbackActions: true,
      generateContent: generateContent as never,
      generateActions: generateActions as never,
      now: () => 42,
    });
    const at = (spy: { mock: { calls: unknown[][] } }, index: number) =>
      spy.mock.calls.map((call) => call[index] as Record<string, unknown>);
    return { result, content: at(generateContent, 2), actions: at(generateActions, 3) };
  }

  it('g5.v16: Flow and source on both writers, the thread live on the narration', async () => {
    const { result, content, actions } = await regenerateSlide('g5.v16');
    if (!result.ok) throw new Error(JSON.stringify(result));
    expect(content[0]!.flowContext).toEqual(FLOW('g5.v16'));
    expect(content[0]!.sourceUnits).toEqual(SOURCE);
    expect(actions.length).toBeGreaterThan(0);
    for (const options of actions) {
      expect(options.flowContext).toEqual(FLOW('g5.v16'));
      expect(options.sourceUnits).toEqual(SOURCE);
      expect((options.ctx as { liveIntents?: unknown }).liveIntents).toEqual({
        open: [{ id: 'Q1', label: 'why does the ball slow down?', openedOnPage: 1 }],
        resolvesHere: [],
        threadsHere: [{ id: 'T1', label: 'the rolling ball' }],
      });
    }
  });

  it('g5.v15 (pinned): today’s page context, no live intents', async () => {
    const { result, actions } = await regenerateSlide('g5.v15');
    expect(result.ok).toBe(true);
    for (const options of actions) {
      expect(options.ctx).toEqual({
        pageIndex: 2,
        totalPages: 3,
        allTitles: ['Opening', 'Friction', 'Check'],
        previousSpeeches: ['narration 1'],
      });
    }
  });
});

function insertRun(version: string, overrides: Partial<InsertOneSceneInput> = {}) {
  const generateContent = vi.fn(async () => ({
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
  }));
  const generateActions = vi.fn(async () => [
    { id: 'a1', type: 'speech', text: 'Friction slows things.' },
  ]);
  const outline = {
    id: 'ins_new',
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
  } as unknown as SceneOutline;
  const input: InsertOneSceneInput = {
    outline,
    newSceneId: 'scene_new',
    scenes: [makeSlideScene('s1', STAGE, 1), makeSlideScene('s2', STAGE, 2)],
    stage,
    eligibleImages: [],
    aiCallFor: () => async () => '',
    registerPolicy: null,
    governed: governed(version),
    teachingModel: { key: 'g5', version },
    planOutlines: PLAN,
    sourceUnits: SOURCE,
    generateContent: generateContent as never,
    generateActions: generateActions as never,
    now: () => 42,
    ...overrides,
  };
  return { input, generateContent, generateActions };
}

describe('GT-07 insertion: Flow and source on the inserted slide', () => {
  const optionsOf = async (version: string) => {
    const { input, generateContent, generateActions } = insertRun(version);
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    const at = (spy: { mock: { calls: unknown[][] } }, index: number) =>
      spy.mock.calls.map((call) => call[index] as Record<string, unknown>);
    return { content: at(generateContent, 2), actions: at(generateActions, 3) };
  };

  it('g5.v16: the canvas writer gets the Flow position; both writers the chosen units', async () => {
    const { content, actions } = await optionsOf('g5.v16');
    expect(content[0]!.flowContext).toEqual(FLOW('g5.v16'));
    expect(content[0]!.sourceUnits).toEqual(SOURCE);
    for (const options of actions) {
      expect(options.flowContext).toEqual(FLOW('g5.v16'));
      expect(options.sourceUnits).toEqual(SOURCE);
      expect(options.ctx).toHaveProperty('liveIntents');
    }
  });

  it('g5.v15 (pinned): unchanged, even when a caller passes units', async () => {
    const { content, actions } = await optionsOf('g5.v15');
    expect(content[0]).not.toHaveProperty('flowContext');
    expect(content[0]).not.toHaveProperty('sourceUnits');
    for (const options of actions) expect(options).not.toHaveProperty('sourceUnits');
  });
});

describe('GT-07 trim: a dropped tagged question or thread is detected and not kept', () => {
  const TRIM_PLAN = [
    {
      id: 'o1',
      type: 'slide',
      title: 'Friction',
      description:
        'Explain friction. [open Q1: why does the ball slow down?] [thread T1: the rolling ball]',
      keyPoints: ['friction'],
      order: 1,
    },
  ] as unknown as SceneOutline[];
  const long = `${Array.from({ length: 4500 }, () => 'كلمة').join(' ')} why does the ball slow down? the rolling ball friction`;
  const trim = async (version: string, trimmed: string) => {
    const scene = {
      id: 'scene-trim',
      outlineId: 'o1',
      order: 1,
      type: 'slide',
      title: 'Friction',
      content: { type: 'slide', contentRole: 'explanation' },
      actions: [{ type: 'speech', text: long }],
    };
    const result = await runLessonBudgetNarrationTrimPass({
      scenes: [scene] as never,
      outlines: TRIM_PLAN,
      factUnits: [],
      maxExplanationMinutes: 20,
      teachingModel: { key: 'g5', version },
      regenerateNarration: async () => [{ type: 'speech', text: trimmed }],
    });
    return { result, scene };
  };

  it('g5.v16: a trim that loses the question and the thread is rejected, the original kept', async () => {
    const { result, scene } = await trim('g5.v16', 'friction is a force.');
    expect(result.rejectedSceneIds).toEqual(['scene-trim']);
    expect(result.intentDropped).toEqual([{ sceneId: 'scene-trim', ids: ['Q1', 'T1'] }]);
    expect(scene.actions[0]!.text).toBe(long);
    const kept = await trim('g5.v16', 'friction: why does the ball slow down? the rolling ball.');
    expect(kept.result.trimmedSceneIds).toEqual(['scene-trim']);
    expect(kept.result.intentDropped).toBeUndefined();
  });

  it('g5.v15 (pinned): no intent check (today’s acceptance)', async () => {
    const { result } = await trim('g5.v15', 'friction is a force.');
    expect(result.intentDropped).toBeUndefined();
    expect(result.trimmedSceneIds).toEqual(['scene-trim']);
  });
});

describe('GT-07 deterministic intent diagnostics and drop detection', () => {
  it('the plan’s intent diagnostics become plan warnings on the outline they point at', () => {
    const warnings = intentPlanWarnings([
      { id: 'a', description: '[open Q1: why?] [open Q1: again]' },
      { id: 'b', description: '[resolve Q2] [thread T1: the ball]' },
    ]);
    expect(warnings.map(({ code, outlineId }) => ({ code, outlineId }))).toEqual([
      { code: 'INTENT_DUPLICATE_OPEN', outlineId: 'a' },
      { code: 'INTENT_RESOLVE_UNKNOWN', outlineId: 'b' },
      { code: 'INTENT_UNRESOLVED', outlineId: 'a' },
      { code: 'INTENT_UNRESOLVED', outlineId: 'b' },
    ]);
    for (const warning of warnings) expect(warning.message).not.toContain('why?');
  });

  it('a resolve slide that stops voicing the question is a drop; an unvoiced label cannot be told', () => {
    expect(
      droppedIntentIds(PLAN, 'p3', 'remember: why does the ball slow down?', 'the answer is A'),
    ).toEqual(['Q1']);
    expect(droppedIntentIds(PLAN, 'p3', 'the answer is A', 'the answer is B')).toEqual([]);
    expect(droppedIntentIds(PLAN, 'unknown', 'ball', '')).toEqual([]);
  });

  it('GTP V1.1 D2: a dropped intent blocks the validated state (Submit/Approve, a G1)', () => {
    // Was: "a reviewer note, never a Submit blocker". The issue is only ever written on a
    // g5.v16 run (`developmentRun`, trim's `developmentModel`); pinned runs never carry it.
    expect(isAdvisorySceneIssue(intentDroppedIssue(['Q1']))).toBe(false);
    const kept = { ...scenes()[0]!, generationIssues: [intentDroppedIssue(['Q1'])] } as AppScene;
    expect(slidesNeedingRegeneration([kept])).toEqual([
      { position: 1, title: kept.title, codes: ['INTENT_DROPPED'] },
    ]);
    // Plan diagnostics stay warnings: they are never scene issues.
    expect(intentPlanWarnings(PLAN).every((warning) => warning.code !== 'INTENT_DROPPED')).toBe(
      true,
    );
  });
});
