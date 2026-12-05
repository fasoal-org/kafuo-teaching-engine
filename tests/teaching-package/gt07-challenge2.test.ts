/**
 * GT-07 challenge 2: the context-parity gaps the challenge found, each reproduced on the
 * REAL writer or caller (stubbed model calls only, never a paid call), each with a pinned
 * negative.
 * - (a) quiz regeneration (and the reviewer fix loop, which regenerates through it): the
 *   real quiz-writer prompt carries the cited units' book text on g5.v16 (here);
 * - (b) insertion source: `scene-insertion-route.test.ts`;
 * - (c) native fallback options: `tests/server/gt07-native-fallback-context.test.ts`;
 * - (d) workbench `patch_stage` mark: `dsl-tools.test.ts`, `generation-tools-governed.test.ts`;
 *   no G1 finding for it: `package-review.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SceneOutline } from '@openmaic/generation';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import type { AppScene } from '@/lib/types/stage';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const STAGE = 'stage-gt07-c2';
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
const PLAN = [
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
    description: 'Explain friction.',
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
    quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
  },
] as unknown as SceneOutline[];
const MARK = 'ZZBOOKTEXT friction opposes motion ZZ';
const SOURCE = [{ id: 'u1', contentRevisionId: '1', text: MARK }];
const snapshot = { outlines: PLAN, createdAt: 1, updatedAt: 1 } as unknown as AppDocumentOutline;
const scenes = (): AppScene[] =>
  PLAN.map((outline, index) => ({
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
            canvas: { id: `c${index}`, type: 'content', elements: [], viewportSize: 1000 },
          },
    actions: [{ id: `a${index}`, type: 'speech', text: `narration ${index + 1}` }],
    sourceContentUnitIds: outline.sourceContentUnitIds,
  })) as unknown as AppScene[];

const PRINTED_FACTS = 'Every Test Point names a printed fact from the cited text.';
const KEY_REFERENCES = [
  {
    tag: 'ITEM_1',
    item: { number: 1, answer: { type: 'number', value: 12 } },
    question: null,
  },
];

/** The real quiz writer's prompts of one regeneration (the model answers nothing usable). */
async function quizWriterPrompts(version: string, keyed = false): Promise<string[]> {
  const prompts: string[] = [];
  const all = scenes();
  await regenerateOneScene({
    scene: all[2]!,
    scenes: all,
    stage,
    outlineSnapshot: snapshot,
    instruction: 'Rewrite the check',
    teachingModel: { key: 'g5', version },
    governed: governed(version),
    sourceUnits: SOURCE,
    ...(keyed ? { checkQuizReferences: KEY_REFERENCES } : {}),
    aiCallFor: () => async (system: string, user: string) => {
      prompts.push(`${system}\n----\n${user}`);
      return '[]';
    },
    registerPolicy: null,
    refuseFallbackActions: true,
    now: () => 42,
  } as never).catch(() => null);
  return prompts.filter((prompt) => prompt.includes('Check friction'));
}

describe('GT-07 challenge 2 (d): a governed regeneration clears the staff workbench mark', () => {
  const MARK_CODE = 'WORKBENCH_UNGOVERNED_OUTPUT';
  async function regenerateMarked(narrationOnly: boolean) {
    const all = scenes();
    const slide = all[1]!;
    const marked = {
      ...slide,
      // The slide's kept classification (a regeneration never changes it).
      content: { ...slide.content, contentRole: 'explanation', contentKind: 'concept' },
      generationIssues: [{ code: MARK_CODE, message: 'staff output' }],
    } as AppScene;
    all[1] = marked;
    return regenerateOneScene({
      scene: marked,
      scenes: all,
      stage,
      outlineSnapshot: snapshot,
      instruction: 'Rewrite the slide',
      teachingModel: { key: 'g5', version: 'g5.v16' },
      governed: governed('g5.v16'),
      sourceUnits: SOURCE,
      aiCallFor: () => async () => '',
      registerPolicy: null,
      refuseFallbackActions: true,
      ...(narrationOnly ? { narrationOnly: true } : {}),
      generateContent: (async () => ({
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
      generateActions: (async () => [
        { id: 'n1', type: 'speech', text: 'Friction opposes the rolling ball.' },
      ]) as never,
      now: () => 42,
    } as never);
  }

  it('a full governed slide regeneration replaces the slide: the mark is gone (Submit unblocked)', async () => {
    const result = await regenerateMarked(false);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const codes = (result.scene.generationIssues ?? []).map((issue) => issue.code);
    expect(codes).not.toContain(MARK_CODE);
  });

  it('a narration-only regeneration keeps the canvas, so it keeps the mark (the staff content stays)', async () => {
    const result = await regenerateMarked(true);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const codes = (result.scene.generationIssues ?? []).map((issue) => issue.code);
    expect(codes).toContain(MARK_CODE);
  });
});

describe('GT-07 challenge 2 (a): quiz regeneration writes from the book on g5.v16', () => {
  it('the real quiz-writer prompt carries the cited unit text on g5.v16', async () => {
    const prompts = await quizWriterPrompts('g5.v16');
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.every((prompt) => /Quiz Content Generator/.test(prompt))).toBe(true);
    expect(prompts.some((prompt) => prompt.includes(MARK))).toBe(true);
    // The printed-facts line is for a keyed check quiz only, as in full generation.
    expect(prompts.some((prompt) => prompt.includes(PRINTED_FACTS))).toBe(false);
  });

  it('a keyed check quiz also gets the printed-facts line on g5.v16', async () => {
    const prompts = await quizWriterPrompts('g5.v16', true);
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.every((prompt) => prompt.includes(MARK))).toBe(true);
    expect(prompts.every((prompt) => prompt.includes(PRINTED_FACTS))).toBe(true);
  });

  it('g5.v15 keeps today’s quiz-writer inputs: no book text', async () => {
    for (const keyed of [false, true]) {
      const prompts = await quizWriterPrompts('g5.v15', keyed);
      expect(prompts.length).toBeGreaterThan(0);
      expect(prompts.some((prompt) => prompt.includes(MARK))).toBe(false);
      expect(prompts.some((prompt) => prompt.includes(PRINTED_FACTS))).toBe(false);
    }
  });
});
