import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { isStrongAttemptCue } from '@/lib/server/teaching-package/attempt-boundary';
import { asksForTry } from '@/lib/server/teaching-package/try-prompt';

import { checkLectureBoardPhase, type PdfImage } from '@openmaic/generation';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import {
  buildSceneAlignmentBaseline,
  deriveSceneAlignment,
} from '@/lib/server/teaching-package/alignment';
import { guideAnswerContextOf } from '@/lib/server/teaching-package/guide-answer-context';
import { guideWrittenQuestionId } from '@/lib/server/teaching-package/guide-written-attempts';
import { slidesNeedingRegeneration } from '@/lib/server/teaching-package/lifecycle';
import type {
  CheckQuizReference,
  QuestionIdentity,
} from '@/lib/server/teaching-package/check-quiz-keys';
import type { QuizBinding } from '@/lib/server/teaching-package/math-planner-assessment';
import { wasAudited } from '@/lib/server/teaching-package/math-planner-counts';
import { deliveredIdentityOf } from '@/lib/server/teaching-package/math-planner-delivery';
import {
  boundQuizReferences,
  boundQuizSourceUnits,
  sealed,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { askedReference } from '@/lib/server/teaching-package/math-planner-identity';
import type { LectureBoardScreenReport } from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import { liftSlideImages } from '@/lib/server/teaching-package/scene-regeneration-images';
import type { AppScene } from '@/lib/types/stage';

import { mathLesson } from '../fixtures/math-planner-lesson';
import { lessonQuizReply, quizRequestKind } from '../fixtures/math-planner-replies';
import { assertJsonValue } from '../../packages/@openmaic/storage/src/runtime/json-value';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

/**
 * AT-G + AT-I (single-slide-regeneration-plan §7): the REAL slide content and
 * Action generators run; only the model boundary (`aiCallFor`) is stubbed.
 */

const STAGE_ID = 'stage-regen-unit';
const SRC_3 = `/api/classroom-media/${STAGE_ID}/media/src_3_abcdef12.jpg`;
const SRC_7 = `/api/classroom-media/${STAGE_ID}/media/src_7_99887766.jpg`;
const FOREIGN = 'https://example.com/fabricated.png';
const INSTRUCTION = 'اجعل الشرح أبسط وأضف مثالاً من الحياة اليومية INSTRUCTION-MARK';
const REASON_MARK = 'REASON-MARK the slide had a wrong formula';
const SAUDI =
  'طيب يا شباب، خلونا الحين نشوف هذي الصورة مع بعض. لو ركزنا شوي بنلاحظ النمط اللي يتكرر، وهذا اللي نبي نفهمه اليوم عشان نبني عليه بعدين.';

const ACTIONS_PROMPT = /^# (Slide|Quiz|Interactive|PBL).*Action Generator/m;

function image(src: string, id = 'img-el') {
  return {
    id,
    type: 'image',
    src,
    left: 500,
    top: 100,
    width: 300,
    height: 200,
    rotate: 0,
    fixedRatio: true,
  };
}

function preImage(elements: unknown[] = [image(SRC_3)]): AppScene {
  return {
    id: 'scene-1',
    stageId: STAGE_ID,
    outlineId: 'o1',
    order: 1,
    title: 'الأنماط',
    type: 'slide',
    createdAt: 1,
    updatedAt: 1,
    content: {
      type: 'slide',
      contentRole: 'example',
      canvas: {
        id: 'canvas-1',
        type: 'content',
        viewportSize: 1000,
        viewportRatio: 0.5625,
        theme: {
          backgroundColor: '#fafafa',
          themeColors: ['#123456'],
          fontColor: '#111111',
          fontName: 'Tajawal',
        },
        elements: [
          {
            id: 't1',
            type: 'text',
            content: '<p>الأنماط</p>',
            left: 60,
            top: 60,
            width: 400,
            height: 60,
            rotate: 0,
            defaultFontName: 'Tajawal',
            defaultColor: '#111',
          },
          ...elements,
        ],
      },
    },
    actions: [{ id: 'a1', type: 'speech', text: SAUDI }],
    learningObjectives: [
      { objectiveRef: 'lo-1', snapshot: { statement: 'يتعرف الأنماط' }, capturedAt: 1 },
    ],
    sourceContentUnitIds: ['cu-1'],
  } as unknown as AppScene;
}

const stage = {
  id: STAGE_ID,
  name: 'Stage',
  createdAt: 1,
  updatedAt: 1,
  language: 'ar',
  subjectCode: 'MATH',
  textDirection: 'rtl',
  languageDirective: 'stage directive',
} as unknown as AppStage;

function snapshot(overrides: Record<string, unknown> = {}): AppDocumentOutline {
  return {
    outlines: [
      {
        id: 'o1',
        order: 1,
        type: 'slide',
        title: 'الأنماط',
        description: 'Explain patterns from the figure.',
        keyPoints: ['patterns'],
        slideType: 'content',
        contentRole: 'example',
        suggestedImageIds: ['src-3'],
        visualPlan: { mode: 'image' },
        ...overrides,
      },
    ],
    sourceVisuals: [
      {
        id: 'src-3',
        contentResourceId: '1',
        pageNumber: 3,
        mimeType: 'image/jpeg',
        sha256: 'abcdef12',
        servingPath: SRC_3,
        description: 'a figure of a pattern',
      },
      {
        id: 'src-7',
        contentResourceId: '1',
        pageNumber: 7,
        mimeType: 'image/jpeg',
        sha256: '99887766',
        servingPath: SRC_7,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as AppDocumentOutline;
}

function content(elements: unknown[]) {
  return JSON.stringify({
    elements: [
      { type: 'text', content: 'الأنماط حولنا', left: 60, top: 60, width: 400, height: 60 },
      ...elements,
    ],
    remark: '',
  });
}

function model(contentReply: string, speech = SAUDI) {
  const prompts: Array<{ stage: string; system: string; user: string; images?: unknown }> = [];
  const aiCallFor =
    (stageLabel: string) => async (system: string, user: string, images?: unknown) => {
      prompts.push({ stage: stageLabel, system, user, ...(images ? { images } : {}) });
      if (ACTIONS_PROMPT.test(system)) return JSON.stringify([{ type: 'text', content: speech }]);
      return contentReply;
    };
  return { prompts, aiCallFor };
}

const policy = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' });

async function run(
  contentReply: string,
  options: {
    pre?: AppScene;
    outline?: AppDocumentOutline;
    speech?: string;
    teachingModel?: { key: string; version: string };
    sacredExerciseUnitIds?: string[];
    others?: AppScene[];
    checkQuizReferences?: CheckQuizReference[];
    checkQuizIdentityOf?: QuestionIdentity;
    checkQuizDeliveredOf?: (questions: readonly unknown[]) => { refs: string[]; unmatched: number };
    checkQuizFigures?: PdfImage[];
    oneSlideCheckUnitIds?: string[];
  } = {},
) {
  const pre = options.pre ?? preImage();
  const stub = model(contentReply, options.speech);
  const result = await regenerateOneScene({
    scene: pre,
    scenes: [pre, ...(options.others ?? [])],
    stage,
    outlineSnapshot: options.outline ?? snapshot(),
    instruction: INSTRUCTION,
    ...(options.checkQuizReferences ? { checkQuizReferences: options.checkQuizReferences } : {}),
    ...(options.checkQuizIdentityOf ? { checkQuizIdentityOf: options.checkQuizIdentityOf } : {}),
    ...(options.checkQuizDeliveredOf ? { checkQuizDeliveredOf: options.checkQuizDeliveredOf } : {}),
    ...(options.checkQuizFigures ? { checkQuizFigures: options.checkQuizFigures } : {}),
    ...(options.oneSlideCheckUnitIds ? { oneSlideCheckUnitIds: options.oneSlideCheckUnitIds } : {}),
    ...(options.teachingModel ? { teachingModel: options.teachingModel } : {}),
    ...(options.sacredExerciseUnitIds
      ? { sacredExerciseUnitIds: options.sacredExerciseUnitIds }
      : {}),
    aiCallFor: stub.aiCallFor,
    registerPolicy: policy,
    refuseFallbackActions: true,
    now: () => 42,
  });
  return { result, prompts: stub.prompts, pre };
}

function imageSrcs(scene: AppScene): string[] {
  if (scene.content.type !== 'slide') return [];
  return scene.content.canvas.elements
    .filter((element) => element.type === 'image')
    .map((element) => (element as unknown as { src: string }).src);
}

describe('regenerateOneScene — AT-G', () => {
  it('sends the instruction to the content model, never the reason, and keeps every invariant', async () => {
    const { result, prompts, pre } = await run(content([image('src-3', 'x')]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const contentPrompt = prompts.find((prompt) => prompt.stage === 'scene-content:slide');
    expect(contentPrompt?.user).toContain('INSTRUCTION-MARK');
    expect(contentPrompt?.user).toContain('EDIT MODE');
    for (const prompt of prompts) {
      expect(prompt.system + prompt.user).not.toContain(REASON_MARK);
      expect(prompt.system + prompt.user).not.toContain('REASON-MARK');
    }
    const scene = result.scene;
    expect(scene.id).toBe(pre.id);
    expect(scene.order).toBe(pre.order);
    expect(scene.outlineId).toBe('o1');
    expect(scene.learningObjectives).toEqual(pre.learningObjectives);
    expect(scene.sourceContentUnitIds).toEqual(['cu-1']);
    expect(scene.createdAt).toBe(1);
    if (scene.content.type !== 'slide' || pre.content.type !== 'slide') throw new Error('slide');
    expect(scene.content.canvas.type).toBe('content');
    expect(scene.content.contentRole).toBe('example');
    expect(scene.content.canvas.id).toBe('canvas-1');
    expect(scene.content.canvas.theme).toEqual(pre.content.canvas.theme);
    expect(scene.actions?.find((action) => action.type === 'speech')?.text).toBe(SAUDI);
  });

  it('carries the language directive and the RTL contract into the content prompt', async () => {
    const { prompts } = await run(content([image('src-3', 'x')]));
    const contentPrompt = prompts.find((prompt) => prompt.stage === 'scene-content:slide')!;
    expect(contentPrompt.system + contentPrompt.user).toContain(policy!.directive.slice(0, 40));
    expect(contentPrompt.system + contentPrompt.user).toMatch(/right-to-left|RTL/i);
  });

  it('a g5.v8 package regenerates a solving slide under the visible-working rule', async () => {
    const RULE = 'Visible working (mandatory)';
    const solving = snapshot({ contentRole: 'worked_example' });
    const contentPromptOf = async (teachingModel?: { key: string; version: string }) => {
      const { prompts } = await run(content([image('src-3', 'x')]), {
        outline: solving,
        ...(teachingModel ? { teachingModel } : {}),
      });
      const found = prompts.find((prompt) => prompt.stage === 'scene-content:slide')!;
      return found.system + found.user;
    };
    expect(await contentPromptOf({ key: 'g5', version: 'g5.v8' })).toContain(RULE);
    expect(await contentPromptOf({ key: 'g5', version: 'g5.v7' })).not.toContain(RULE);
    expect(await contentPromptOf()).not.toContain(RULE);
  });

  it('a g5.v10 package sends every edit instruction to the narration too (learner-first W4)', async () => {
    const narrationOf = async (teachingModel: { key: string; version: string }) => {
      const { prompts } = await run(content([image('src-3', 'x')]), { teachingModel });
      const found = prompts.find((prompt) => ACTIONS_PROMPT.test(prompt.system))!;
      return found.user;
    };
    // An AI-review fix changed «اليمين» to «اليسار» on the canvas only (item 208 slide
    // 21): on g5.v10 the narration model gets the same instruction as the canvas.
    expect(await narrationOf({ key: 'g5', version: 'g5.v10' })).toContain('INSTRUCTION-MARK');
    expect(await narrationOf({ key: 'g5', version: 'g5.v8' })).not.toContain('INSTRUCTION-MARK');
  });

  it("a MATH slide keeps the package's logic notation (\\sim, T/F) — lessons 1-2 / 1-3", async () => {
    const row = (...texts: string[]) =>
      texts.map((text, i) => ({ id: `c-${text}-${i}`, colspan: 1, rowspan: 1, text }));
    const tableOf = (id: string, body: string[]) => ({
      id,
      type: 'table',
      left: 100,
      top: 250,
      width: 400,
      height: 120,
      rotate: 0,
      colWidths: [0.5, 0.5],
      cellMinHeight: 40,
      data: [row('p', '∼p'), row(...body)],
      outline: { width: 1, style: 'solid', color: '#333333' },
    });
    const latexOf = (id: string, latex: string) => ({
      id,
      type: 'latex',
      latex,
      left: 100,
      top: 150,
      width: 300,
      height: 60,
    });
    // Another slide of the package, as the run normalised it to the book.
    const other = {
      ...preImage([latexOf('l0', '\\sim p \\rightarrow \\sim q'), tableOf('tb0', ['T', 'F'])]),
      id: 'scene-2',
      outlineId: 'o2',
      order: 2,
    } as AppScene;
    const reply = content([
      latexOf('l1', '\\neg p \\to \\neg q'),
      tableOf('tb1', ['ص', 'خ']),
      image('src-3', 'x'),
    ]);

    const { result } = await run(reply, { others: [other] });
    expect(result.ok).toBe(true);
    if (!result.ok || result.scene.content.type !== 'slide') throw new Error('slide');
    const elements = result.scene.content.canvas.elements as unknown as Array<
      Record<string, unknown>
    >;
    const latex = elements.find((element) => element.type === 'latex')!;
    expect(latex.latex).toBe('{\\sim} p \\to {\\sim} q');
    expect(String(latex.html)).not.toContain('¬');
    const table = elements.find((element) => element.type === 'table') as {
      data: Array<Array<{ text: string }>>;
    };
    expect(table.data[1].map((cell) => cell.text)).toEqual(['T', 'F']);

    // Control: a package that shows no notation leaves the regenerated slide as written.
    const { result: alone } = await run(reply);
    if (!alone.ok || alone.scene.content.type !== 'slide') throw new Error('slide');
    const kept = (
      alone.scene.content.canvas.elements as unknown as Array<Record<string, unknown>>
    ).find((element) => element.type === 'latex')!;
    expect(kept.latex).toBe('\\neg p \\to \\neg q');
  });

  it('an unparsable content answer fails with SCENE_CONTENT_GENERATION_FAILED and no Action call', async () => {
    const { result, prompts } = await run('not json');
    expect(result).toMatchObject({ ok: false, code: 'SCENE_CONTENT_GENERATION_FAILED' });
    expect(prompts.filter((prompt) => ACTIONS_PROMPT.test(prompt.system))).toHaveLength(0);
  });

  it('persistent MSA narration fails with SPEECH_REGISTER_NONCOMPLIANT after three Action calls', async () => {
    // Experiment C5.10 (owner, 2 Dec 2026): the register check judges 40 Arabic words and
    // up, so this MSA narration gained one formal sentence; what it tests is unchanged.
    const msa =
      'مرحبًا بكم يا طلاب. لنبدأ بسؤال بسيط: ماذا يمكن أن تكشفه إجابات مجموعة من الأشخاص؟ قد تبدو الإجابات منفصلة، لكن عند جمعها قد يظهر بينها اتجاه أو نمط يستحق الانتباه. وفي هذا الدرس سوف نتعرف على طرق تنظيم البيانات وتمثيلها بصورة واضحة ودقيقة.';
    const { result, prompts } = await run(content([image('src-3', 'x')]), { speech: msa });
    expect(result).toMatchObject({ ok: false, code: 'SPEECH_REGISTER_NONCOMPLIANT' });
    expect(prompts.filter((prompt) => ACTIONS_PROMPT.test(prompt.system))).toHaveLength(3);
  });

  it('refuses fallback Actions (an unusable Action answer) with SCENE_ACTION_GENERATION_FAILED', async () => {
    const pre = preImage();
    const prompts: string[] = [];
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot(),
      instruction: INSTRUCTION,
      aiCallFor: () => async (system) => {
        prompts.push(system);
        return ACTIONS_PROMPT.test(system) ? 'garbage' : content([image('src-3', 'x')]);
      },
      registerPolicy: policy,
      refuseFallbackActions: true,
    });
    expect(result).toMatchObject({ ok: false, code: 'SCENE_ACTION_GENERATION_FAILED' });
  });

  it('an empty answer is refused, never saved as a regenerated slide (owner, 26 Nov 2026)', async () => {
    const { result } = await run(JSON.stringify({ elements: [], remark: '' }), {
      pre: preImage([]),
      outline: snapshot({ suggestedImageIds: undefined, visualPlan: undefined }),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('SCENE_CONTENT_GENERATION_FAILED');
    expect(result.message).toContain('came back empty');
  });

  it('refuses a Scene that is neither a slide nor a quiz', async () => {
    const interactive = {
      ...preImage(),
      type: 'interactive',
      content: { type: 'interactive', html: '<div></div>' },
    } as unknown as AppScene;
    const { result } = await run(content([]), { pre: interactive });
    expect(result).toMatchObject({ ok: false, code: 'SCENE_TYPE_NOT_REGENERABLE' });
  });
});

// D-5 A (2 Nov 2026): after a reviewer deletes an image, the narration alone.
describe('regenerateOneScene — narration only', () => {
  const DELETED_ISSUE = { code: 'NARRATION_DESCRIBES_DELETED_IMAGE', message: 'stale narration' };
  const OTHER_ISSUE = { code: 'SPEECH_REGISTER_NONCOMPLIANT', message: 'register' };
  const plannedLogo = () =>
    snapshot({ imagePlans: [{ imageId: 'src-3', shows: 'GREEN-DOTS-MARK' }] });

  async function narrate(pre: AppScene, outline = plannedLogo()) {
    const stub = model('NOT-USED: no content call');
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: outline,
      instruction: INSTRUCTION,
      narrationOnly: true,
      aiCallFor: stub.aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    return { result, prompts: stub.prompts };
  }

  it('keeps the canvas, sends no content call, and never describes the deleted image', async () => {
    const pre = {
      ...preImage([]),
      generationIssues: [OTHER_ISSUE, DELETED_ISSUE],
    } as unknown as AppScene;
    const { result, prompts } = await narrate(pre);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(prompts.map((prompt) => prompt.stage)).toEqual(['scene-actions']);
    const actionsPrompt = prompts[0]!;
    expect(actionsPrompt.user).toContain('INSTRUCTION-MARK');
    expect(actionsPrompt.system + actionsPrompt.user).not.toContain('GREEN-DOTS-MARK');
    expect(actionsPrompt.system + actionsPrompt.user).not.toContain(SRC_3);
    expect(result.scene.content).toEqual(pre.content);
    expect(imageSrcs(result.scene)).toEqual([]);
    expect(result.scene.actions?.find((action) => action.type === 'speech')?.text).toBe(SAUDI);
    expect(result.scene.generationIssues).toEqual([OTHER_ISSUE]);
    expect(result.scene.updatedAt).toBe(42);
  });

  it('an image still on the canvas keeps its planned note (control)', async () => {
    const pre = { ...preImage(), generationIssues: [DELETED_ISSUE] } as unknown as AppScene;
    const { result, prompts } = await narrate(pre);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(prompts[0]!.user).toContain('GREEN-DOTS-MARK');
    expect(result.scene.content).toEqual(pre.content);
    expect(result.scene).not.toHaveProperty('generationIssues');
  });

  it('a quiz narration alone is refused before any model call', async () => {
    const quiz = {
      ...preImage(),
      type: 'quiz',
      content: { type: 'quiz', questions: [] },
    } as unknown as AppScene;
    const { result, prompts } = await narrate(quiz);
    expect(result).toMatchObject({ ok: false, code: 'SCENE_TYPE_NOT_REGENERABLE' });
    expect(prompts).toEqual([]);
  });
});

// 3 Oct 2026: a quiz is regenerated like a slide, minus the canvas.
describe('regenerateOneScene — quiz', () => {
  const currentQuestion = {
    id: 'placeholder_q1',
    type: 'short_answer',
    question: 'CURRENT-QUESTION-MARK',
    hasAnswer: false,
  };
  function quizPre(): AppScene {
    return {
      ...preImage(),
      type: 'quiz',
      content: { type: 'quiz', questions: [currentQuestion] },
      actions: [{ id: 'a1', type: 'speech', text: SAUDI }],
      generationIssues: [{ code: 'GOVERNED_SCENE_GENERATION_FAILED', message: 'placeholder' }],
    } as unknown as AppScene;
  }
  const quizOutline = () =>
    snapshot({
      type: 'quiz',
      quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
      suggestedImageIds: undefined,
      visualPlan: undefined,
      slideType: undefined,
      contentRole: undefined,
    });
  const QUESTIONS = JSON.stringify([
    {
      type: 'single',
      question: 'ما الحد التالي؟ 2، 4، 6، ...',
      options: ['7', '8', '9', '10'],
      answer: ['B'],
      analysis: 'نضيف 2 كل مرة.',
    },
  ]);

  it('sends the instruction and the current questions to the quiz model and keeps every invariant', async () => {
    const { result, prompts, pre } = await run(QUESTIONS, {
      pre: quizPre(),
      outline: quizOutline(),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const contentPrompt = prompts.find((prompt) => prompt.stage === 'scene-content:quiz');
    expect(contentPrompt?.user).toContain('INSTRUCTION-MARK');
    expect(contentPrompt?.user).toContain('CURRENT-QUESTION-MARK');
    expect(result.scene.id).toBe(pre.id);
    expect(result.scene.type).toBe('quiz');
    expect(result.scene.content.type).toBe('quiz');
    if (result.scene.content.type === 'quiz') {
      expect(result.scene.content.questions).toHaveLength(1);
    }
    // The regenerated scene is fresh: the generation marker is gone.
    expect(result.scene.generationIssues).toBeUndefined();
  });

  it('an unparsable quiz answer fails and writes nothing', async () => {
    const { result } = await run('not json', { pre: quizPre(), outline: quizOutline() });
    expect(result).toMatchObject({ ok: false, code: 'SCENE_CONTENT_GENERATION_FAILED' });
  });

  // W6: a bank quiz shows Kafuo question-bank questions; nothing is generated.
  it('refuses a bank quiz Scene before any model call', async () => {
    const bank = {
      ...quizPre(),
      content: { type: 'quiz', questions: [] },
      questionSource: 'bank',
      generationIssues: undefined,
    } as unknown as AppScene;
    const { result, prompts } = await run(QUESTIONS, { pre: bank, outline: quizOutline() });
    expect(result).toMatchObject({ ok: false, code: 'BANK_QUIZ_NOT_REGENERABLE' });
    expect(prompts).toEqual([]);
  });

  // g5.v12 (QZ-2, Q-AK): a banked check quiz is regenerated from its references only.
  const REFERENCE: CheckQuizReference = {
    tag: 'ITEM_1',
    item: {
      contentUnitId: 'u2',
      label: '1',
      element: 'try_it',
      number: 1,
      letter: null,
      display: '1',
      answer: { type: 'number', value: 8 },
    },
    question: 'ما الحد التالي؟ 2، 4، 6، ...',
  };
  const tagged = (key: string) =>
    JSON.stringify([{ ...JSON.parse(QUESTIONS)[0], reference: 'ITEM_1', answer: [key] }]);

  it.each([1, 2])(
    'QZ-2: scoped derived key repeats both audits and preserves the review mark (choice %i)',
    async (choice) => {
      const pre = {
        ...quizPre(),
        teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
        generationIssues: [{ code: 'QUIZ_DERIVED_KEY_REVIEW', message: 'review' }],
        content: {
          type: 'quiz',
          questions: [
            {
              ...JSON.parse(QUESTIONS)[0],
              id: 'q',
              options: ['7', '8', '9', '10'].map((label, i) => ({ label, value: 'ABCD'[i] })),
            },
          ],
        },
      } as AppScene;
      const stub = model(QUESTIONS);
      let audits = 0;
      const result = await regenerateOneScene({
        scene: pre,
        scenes: [pre],
        stage: { ...stage, teachingMode: 'whiteboard' },
        outlineSnapshot: quizOutline(),
        instruction: INSTRUCTION,
        checkQuizReferences: [],
        sourceUnits: [{ id: 'cu-1', text: 'نضيف 2 كل مرة.', title: 'الأنماط' }],
        teachingModel: { key: 'g5', version: 'g5.v16' },
        registerPolicy: policy,
        refuseFallbackActions: true,
        aiCallFor: (label) => async (system, user) => {
          if (system.startsWith('Independent mathematics')) {
            audits++;
            return '[{"question":1,"issues":[]}]';
          }
          if (system.startsWith('Blind mathematics')) {
            audits++;
            expect(JSON.parse(user)).not.toHaveProperty('answer');
            return JSON.stringify({ choice, unique: true, grounded: true, reason: 'add two' });
          }
          return stub.aiCallFor(label)(system, user);
        },
      });
      expect(audits).toBe(2);
      if (choice === 2)
        expect(result).toMatchObject({
          ok: true,
          scene: { generationIssues: pre.generationIssues },
        });
      else
        expect(result).toMatchObject({
          ok: false,
          details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
        });
    },
  );

  it('QZ-2: no reference refuses the regeneration before any model call; nothing is written', async () => {
    const { result, prompts } = await run(tagged('B'), {
      pre: quizPre(),
      outline: quizOutline(),
      checkQuizReferences: [],
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'SCENE_CONTENT_GENERATION_FAILED',
      details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
    });
    expect(prompts).toEqual([]);
  });

  it('QZ-2: a verified key is written without its tag; a wrong one twice writes nothing', async () => {
    const { result, prompts } = await run(tagged('B'), {
      pre: quizPre(),
      outline: quizOutline(),
      checkQuizReferences: [REFERENCE],
    });
    expect(result.ok).toBe(true);
    const contentPrompts = prompts.filter((prompt) => prompt.stage === 'scene-content:quiz');
    expect(contentPrompts).toHaveLength(1);
    expect(contentPrompts[0]!.user).toContain('ANSWER KEYS ARE CHECKED BY CODE');
    if (result.ok && result.scene.content.type === 'quiz') {
      expect(result.scene.content.questions[0]).not.toHaveProperty('reference');
    }
    // «9» is not the approved 8: one corrected regeneration, then nothing is written.
    const wrong = await run(tagged('C'), {
      pre: quizPre(),
      outline: quizOutline(),
      checkQuizReferences: [REFERENCE],
    });
    expect(wrong.result).toMatchObject({
      ok: false,
      details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
    });
    expect(wrong.prompts.filter((prompt) => prompt.stage === 'scene-content:quiz')).toHaveLength(2);
  });

  it('Planner V3: a right key on another book item, or on one nothing proves, writes nothing', async () => {
    const asks = (verdict: ReturnType<QuestionIdentity>) =>
      run(tagged('B'), {
        pre: quizPre(),
        outline: quizOutline(),
        checkQuizReferences: [REFERENCE],
        checkQuizIdentityOf: (stem, reference, question) => {
          expect(stem).toBe(JSON.parse(QUESTIONS)[0].question);
          expect(reference).toBe(REFERENCE);
          // The whole question: an option can bring in another item.
          expect(question?.options).toHaveLength(4);
          return verdict;
        },
      });
    expect((await asks('bound')).result.ok).toBe(true);
    for (const verdict of ['other', 'unproven'] as const) {
      const refused = await asks(verdict);
      expect(refused.result).toMatchObject({
        ok: false,
        details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
      });
      expect(
        refused.prompts.filter((prompt) => prompt.stage === 'scene-content:quiz'),
      ).toHaveLength(2);
    }
  });

  it('Planner V3: the writer sees the bound picture and which unit it belongs to, and no other', async () => {
    const quiz = (figures?: PdfImage[]) =>
      run(tagged('B'), {
        pre: quizPre(),
        outline: quizOutline(),
        checkQuizReferences: [REFERENCE],
        ...(figures ? { checkQuizFigures: figures } : {}),
      });
    const unit = String(REFERENCE.item.contentUnitId);
    const figure = { id: 'src-1', src: 'data:image/png;base64,AA==', pageNumber: 3 };
    const { result, prompts } = await quiz([
      { ...figure, sourceContentUnitIds: [unit, 'elsewhere'] },
    ]);
    expect(result.ok).toBe(true);
    const [written, ...rest] = prompts;
    expect(written!.images).toEqual([{ id: 'src-1', src: figure.src }]);
    expect(written!.user).toContain(JSON.stringify([{ id: 'src-1', units: [unit] }]));
    expect(rest.some((prompt) => 'images' in prompt)).toBe(false);
    // Without one the request is what it was.
    const [plain] = (await quiz()).prompts;
    expect(plain).not.toHaveProperty('images');
    expect(written!.user.startsWith(plain!.user)).toBe(true);
  });

  describe('Planner V3: the quiz bound to its one conceptual question, in a lesson with a guide', () => {
    const lesson = mathLesson();
    const pool = lesson.projection.pools.objectives.at(-1)!;
    const concept = pool.records.find(({ identity }) => identity.kind === 'concept')!;
    const binding: QuizBinding = sealed({
      outlineId: 'o1',
      objectiveRef: pool.objectiveRef,
      assessmentPosition: pool.assessmentPosition,
      items: [concept],
      points: ['الفكرة'],
    });
    const guideAnswers = guideAnswerContextOf({
      teachingModel: { key: 'g5', version: 'g5.v16' },
      snapshot: {
        teacherGuide: lesson.guide!,
        bookStructure: lesson.input.book,
        subjectCode: 'MATH',
      },
      units: lesson.units.map(({ id, text }, orderIndex) => ({
        unitId: id,
        orderIndex,
        normalizedText: text,
      })),
      language: 'ar',
    })!;
    const passages = boundQuizSourceUnits(
      binding,
      lesson.units.map(({ id, text }) => ({ id, text, title: null })),
      lesson.evidence,
    );
    const asked = (question: string, right: string) => ({
      id: 'q',
      type: 'single',
      question,
      options: [right, 'أ', 'ب', 'ج'].map((label, i) => ({ label, value: 'ABCD'[i] })),
      answer: ['A'],
      analysis: 'من الدرس.',
    });
    const SOUND = asked('كيف يكون ميل المستقيمات المتوازية؟', 'الميل نفسه');
    /** As a package stores it: the citations are in its plan entry alone. */
    const inPlace = (questions: object[], generationIssues?: object[]) => {
      const { sourceContentUnitIds: _cited, ...pre } = quizPre();
      return {
        ...pre,
        teachingStage: { key: 'outcome_check_understanding', flowIndex: 6 },
        content: { type: 'quiz', questions },
        generationIssues,
      } as unknown as AppScene;
    };
    const MARK = [{ code: 'QUIZ_DERIVED_KEY_REVIEW', message: 'review' }];
    async function rewrite(pre: AppScene, options: { solver?: unknown; conceptual?: false } = {}) {
      const prompts: string[] = [];
      const plan = quizOutline();
      plan.outlines[0]!.sourceContentUnitIds = concept.unitIds;
      const result = await regenerateOneScene({
        scene: pre,
        scenes: [pre],
        stage: { ...stage, teachingMode: 'whiteboard', subjectCode: 'MATH' },
        outlineSnapshot: plan,
        instruction: INSTRUCTION,
        checkQuizReferences: [],
        ...(options.conceptual === false ? {} : { checkQuizConceptual: true }),
        checkQuizDeliveredOf: (questions) =>
          deliveredIdentityOf(binding, questions, lesson.evidence),
        guideAnswers,
        sourceUnits: passages,
        teachingModel: { key: 'g5', version: 'g5.v16' },
        registerPolicy: policy,
        refuseFallbackActions: true,
        aiCallFor: (label) => async (system, user) => {
          prompts.push(`${system}\n${user}`);
          if (label === 'scene-actions') return JSON.stringify([{ type: 'text', content: SAUDI }]);
          return JSON.stringify(
            options.solver !== undefined && quizRequestKind(system, user) === 'solver'
              ? options.solver
              : lessonQuizReply(system, user, {
                  conceptual: () => [
                    { ...SOUND, options: SOUND.options.map(({ label: text }) => text) },
                  ],
                }),
          );
        },
        now: () => 42,
      });
      return { result, prompts };
    }

    it.each<[string, AppScene]>([
      ['as the run left it', inPlace([SOUND], MARK)],
      ['spoiled by an edit', inPlace([asked('ما عاصمة فرنسا؟', 'باريس')], MARK)],
      ['spoiled, with its mark gone', inPlace([asked('ما عاصمة فرنسا؟', 'باريس')])],
      ['left with no readable question', inPlace([{ ...SOUND, options: [] }], MARK)],
    ])('is written again, solved independently and marked: %s', async (_name, pre) => {
      const { result, prompts } = await rewrite(pre);
      if (!result.ok || result.scene.content.type !== 'quiz')
        throw new Error(JSON.stringify(result));
      expect(result.scene.content.questions.map(({ question }) => question)).toEqual([
        SOUND.question,
      ]);
      expect(result.scene.generationIssues?.map(({ code }) => code)).toContain(
        'QUIZ_DERIVED_KEY_REVIEW',
      );
      // The mark of the solution just made, never the one the old question had.
      expect(result.scene.generationIssues?.map(({ message }) => message)).not.toContain('review');
      // What the check read is what was stored, and the same question with other words is not.
      const [stored] = result.scene.content.questions;
      expect(wasAudited(stored, result.scene.auditedQuestions)).toBe(true);
      expect(wasAudited({ ...stored, analysis: 'شرح آخر.' }, result.scene.auditedQuestions)).toBe(
        false,
      );
      expect(prompts.filter((sent) => sent.includes('Blind mathematics solver'))).toHaveLength(1);
      // No approved answer of any other item is in what the models read.
      expect(prompts.join('\n')).not.toMatch(/ANSWER-|\(31, 33\)/);
    });

    it('is not written when the independent solution does not agree', async () => {
      const { result } = await rewrite(inPlace([SOUND], MARK), { solver: {} });
      expect(result).toMatchObject({
        ok: false,
        details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
      });
    });

    it('is refused as before where the plan did not bind it', async () => {
      const { result, prompts } = await rewrite(inPlace([SOUND], MARK), { conceptual: false });
      expect(result).toMatchObject({
        ok: false,
        details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
      });
      expect(prompts).toEqual([]);
    });
  });

  describe('Planner V3: a quiz bound to two book items', () => {
    const lesson = mathLesson();
    const records = lesson.projection.pools.objectives[0]!.records;
    const itemOf = (label: string) =>
      records.find(({ identity }) => identity.kind === 'item' && identity.label === label)!;
    const binding: QuizBinding = sealed({
      outlineId: 'o1',
      objectiveRef: 'lo-1',
      assessmentPosition: 2,
      items: [itemOf('7'), itemOf('8')],
      points: ['السابع', 'الثامن'],
    });
    const POINTS = { 6: '(21, 23)، (22, 26)', 7: '(31, 33)، (32, 36)', 8: '(41, 43)، (42, 46)' };
    /** Every one of these items has the same approved answer, 3. */
    const slopeOf = (item: keyof typeof POINTS, reference?: string) => ({
      id: `q-${item}`,
      type: 'single',
      question: `ما ميل المستقيم المار بالنقطتين ${POINTS[item]}؟`,
      options: ['3', '4', '5', '6'].map((label, index) => ({ value: 'ABCD'[index], label })),
      answer: ['A'],
      analysis: 'نقسم فرق الصادات على فرق السينات.',
      ...(reference ? { reference } : {}),
    });
    const regenerate = (
      inPlace: ReadonlyArray<keyof typeof POINTS>,
      answer: ReturnType<typeof slopeOf>[],
      deliveredOf = (questions: readonly unknown[]) =>
        deliveredIdentityOf(binding, questions, lesson.evidence),
    ) =>
      run(JSON.stringify(answer), {
        pre: {
          ...quizPre(),
          auditedQuestions: ['previous-independent-check'],
          content: { type: 'quiz', questions: inPlace.map((item) => slopeOf(item)) },
        } as unknown as AppScene,
        outline: quizOutline(),
        teachingModel: { key: 'g5', version: 'g5.v16' },
        checkQuizReferences: boundQuizReferences(binding, lesson.evidence),
        checkQuizIdentityOf: (stem, reference, question) =>
          askedReference(stem, reference, lesson.evidence, question),
        checkQuizDeliveredOf: deliveredOf,
      });
    const calls = (prompts: Array<{ stage: string }>, stageLabel: string) =>
      prompts.filter((prompt) => prompt.stage === stageLabel).length;

    it('keeps both, in the order of the binding and without their tags', async () => {
      const { result, prompts } = await regenerate(
        [7, 8],
        [slopeOf(8, 'ITEM_2'), slopeOf(7, 'ITEM_1')],
      );
      if (!result.ok || result.scene.content.type !== 'quiz') throw new Error('not written');
      expect(result.scene.auditedQuestions).toBeUndefined();
      const { questions } = result.scene.content;
      // The book's own words. The digits follow the lesson after the check, so the final text
      // is read once more.
      expect(questions.map(({ question }) => question)).toEqual([
        'أوجد ميل المستقيم المار بالنقطتين في كل مما يأتي:\n(٣١, ٣٣)، (٣٢, ٣٦)',
        'أوجد ميل المستقيم المار بالنقطتين في كل مما يأتي:\n(٤١, ٤٣)، (٤٢, ٤٦)',
      ]);
      expect(prompts[0]!.user).toContain('copy the complete Book question into "question"');
      expect(JSON.stringify(questions)).not.toContain('ITEM_');
      expect(deliveredIdentityOf(binding, questions, lesson.evidence)).toEqual({
        refs: binding.items.map(({ ref }) => ref),
        unmatched: 0,
      });
      expect(calls(prompts, 'scene-content:quiz')).toBe(1);
    });

    it('puts the book’s words in place of a wording nobody has read before', async () => {
      const fresh = {
        ...slopeOf(7, 'ITEM_1'),
        question: 'خط يعبر (31, 33) ثم (32, 36). كم تبلغ درجة انحداره يا ترى؟',
      };
      const { result, prompts } = await regenerate([7, 8], [fresh, slopeOf(8, 'ITEM_2')]);
      if (!result.ok || result.scene.content.type !== 'quiz') throw new Error('not written');
      expect(result.scene.content.questions[0]!.question).toContain('أوجد ميل المستقيم');
      expect(JSON.stringify(result.scene.content.questions)).not.toContain('انحداره');
      expect(calls(prompts, 'scene-content:quiz')).toBe(1);
    });

    it.each([
      ['one question for two', [slopeOf(7, 'ITEM_1')], 1],
      // Item 6 has the answer of item 8, so its key is right: only its words tell.
      ['a sibling in place of the second', [slopeOf(7, 'ITEM_1'), slopeOf(6, 'ITEM_2')], 2],
      ['the first item twice', [slopeOf(7, 'ITEM_1'), slopeOf(7, 'ITEM_2')], 2],
    ])('writes nothing when it gets %s', async (_name, answer, contentCalls) => {
      const { result, prompts } = await regenerate([7, 8], answer);
      expect(result).toMatchObject({
        ok: false,
        code: 'SCENE_CONTENT_GENERATION_FAILED',
        details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
      });
      // Today's one correction and no other call: the narration is never paid for.
      expect(calls(prompts, 'scene-content:quiz')).toBe(contentCalls);
      expect(calls(prompts, 'scene-actions')).toBe(0);
    });

    // Review 3, defect 1: the key, the options and the wording are right, and the explanation
    // solves something else. No independent audit reads a regenerated book quiz.
    it('R3-core keeps the old quiz when an explanation contradicts its own question', async () => {
      const wrong = { ...slopeOf(7, 'ITEM_1'), analysis: 'الإجابة هي 5 لأن 2 + 3 = 5.' };
      // Also a quiz that did not ask that item: the fault is not dropped in silence.
      for (const inPlace of [[7, 8], [8]] as const) {
        const { result, prompts } = await regenerate(inPlace, [wrong, slopeOf(8, 'ITEM_2')]);
        expect(result).toMatchObject({
          ok: false,
          code: 'SCENE_CONTENT_GENERATION_FAILED',
          details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
        });
        // The one existing correction, and nothing after it.
        expect(calls(prompts, 'scene-content:quiz')).toBe(2);
        expect(calls(prompts, 'scene-actions')).toBe(0);
      }
      const sound = await regenerate([7, 8], [slopeOf(7, 'ITEM_1'), slopeOf(8, 'ITEM_2')]);
      expect(sound.result.ok).toBe(true);
      expect(calls(sound.prompts, 'scene-content:quiz')).toBe(1);
    });

    it('asks for every bound item of a quiz already short, and takes no less than it had', async () => {
      const same = await regenerate([7], [slopeOf(7, 'ITEM_1')]);
      expect(same.result.ok).toBe(true);
      expect(same.prompts[0]!.user).toContain('ITEM_2');
      expect((await regenerate([7], [slopeOf(8, 'ITEM_2')])).result.ok).toBe(false);
      const whole = await regenerate([7], [slopeOf(7, 'ITEM_1'), slopeOf(8, 'ITEM_2')]);
      expect(whole.result.ok).toBe(true);
    });

    it('reads the questions once more as they will be stored', async () => {
      const whole = { refs: binding.items.map(({ ref }) => ref), unmatched: 0 };
      const read = vi
        .fn<(questions: readonly unknown[]) => typeof whole>()
        .mockReturnValueOnce(whole) // The quiz in place.
        .mockReturnValueOnce(whole) // The model's answer.
        .mockReturnValue({ refs: whole.refs.slice(0, 1), unmatched: 1 });
      const { result } = await regenerate(
        [7, 8],
        [slopeOf(7, 'ITEM_1'), slopeOf(8, 'ITEM_2')],
        read,
      );
      expect(result).toMatchObject({
        ok: false,
        details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
      });
      expect(read).toHaveBeenCalledTimes(3);
    });
  });

  // GTP DG5 T2 (D-2): a typed check question's key is checked against the approved answer
  // on g5.v16 only; every other version keeps today's rule (it cannot be checked).
  it('DG5 T2: a typed numeric key equal to the approved answer is kept on g5.v16, never on g5.v15', async () => {
    const typed = JSON.stringify([
      {
        id: 'n1',
        type: 'numeric',
        question: 'ما الحد التالي؟ 2، 4، 6، ...',
        answer: ['8'],
        numeric: {},
        points: 1,
        reference: 'ITEM_1',
      },
    ]);
    const v16 = await run(typed, {
      pre: quizPre(),
      outline: quizOutline(),
      checkQuizReferences: [REFERENCE],
      teachingModel: { key: 'g5', version: 'g5.v16' },
    });
    expect(v16.result.ok).toBe(true);
    if (v16.result.ok && v16.result.scene.content.type === 'quiz') {
      expect(v16.result.scene.content.questions[0]).toMatchObject({ type: 'numeric' });
      expect(v16.result.scene.content.questions[0]).not.toHaveProperty('reference');
    }
    const v15 = await run(typed, {
      pre: quizPre(),
      outline: quizOutline(),
      checkQuizReferences: [REFERENCE],
      teachingModel: { key: 'g5', version: 'g5.v15' },
    });
    expect(v15.result).toMatchObject({
      ok: false,
      details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
    });
  });

  // g5.v12 (fact coverage F-W4): a printed fact as a reference; its key is the fact as printed.
  const FACT = {
    tag: 'FACT_1',
    item: {
      contentUnitId: 'u3',
      display: 'printed fact' as const,
      number: null,
      answer: { type: 'text' as const, value: 'Dobson' },
    },
    question: null,
    fact: { unitId: 'u3', kind: 'name', text: 'Dobson' },
  };
  const factQuestion = (label: string) =>
    JSON.stringify([
      {
        id: 'q1',
        type: 'single',
        question: 'Who measured ozone?',
        reference: 'FACT_1',
        options: [
          { value: 'A', label },
          { value: 'B', label: 'Davis' },
        ],
        answer: ['A'],
      },
    ]);

  it('F-W4: a question keyed on a printed fact is verified against the fact as printed, and written without its tag', async () => {
    const { result, prompts } = await run(factQuestion('Dobson'), {
      pre: quizPre(),
      outline: quizOutline(),
      checkQuizReferences: [REFERENCE, FACT],
    });
    expect(result.ok).toBe(true);
    const contentPrompts = prompts.filter((prompt) => prompt.stage === 'scene-content:quiz');
    expect(contentPrompts).toHaveLength(1);
    // The writer is told what a printed fact is, and the fact itself.
    expect(contentPrompts[0]!.user).toContain(
      'A printed fact (FACT_1, …) is a fact the book prints in its text',
    );
    expect(contentPrompts[0]!.user).toContain('Printed fact: Dobson');
    if (result.ok && result.scene.content.type === 'quiz') {
      expect(result.scene.content.questions[0]).toMatchObject({
        question: 'Who measured ozone?',
        answer: ['A'],
      });
      expect(result.scene.content.questions[0]).not.toHaveProperty('reference');
    }
    // A paraphrase of the fact keys nothing (never mere containment): one corrected
    // regeneration, then nothing is written (A-32).
    const paraphrase = await run(factQuestion('the scientist Dobson'), {
      pre: quizPre(),
      outline: quizOutline(),
      checkQuizReferences: [REFERENCE, FACT],
    });
    expect(paraphrase.result).toMatchObject({
      ok: false,
      details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
    });
    expect(
      paraphrase.prompts.filter((prompt) => prompt.stage === 'scene-content:quiz'),
    ).toHaveLength(2);
  });
});

// 4 Oct 2026: package Scenes are stored without `sourceContentUnitIds` while
// their stored plan carries them. The plan's values must never reach the
// candidate (the invariant check refused every such regeneration).
describe('regenerateOneScene — the pre-image owns the kept fields', () => {
  function withoutKeptFields(scene: AppScene): AppScene {
    const {
      sourceContentUnitIds: _units,
      teachingStage: _stage,
      teachingSkills: _skills,
      ...rest
    } = scene as AppScene & Record<string, unknown>;
    return rest as AppScene;
  }
  const planned = {
    sourceContentUnitIds: ['3669', '3672'],
    teachingStage: { key: 'outcome_check_understanding', flowIndex: 7 },
    teachingSkills: {
      primary: { skillId: 'feynman-learning', version: 'v1' },
      classification: 'instructional',
    },
  };
  const QUESTIONS = JSON.stringify([
    {
      type: 'single',
      question: 'ما الحد التالي؟ 2، 4، 6، ...',
      options: ['7', '8', '9', '10'],
      answer: ['B'],
    },
  ]);

  it('a slide regenerates when only its plan carries source units, stage and skills', async () => {
    const pre = withoutKeptFields(preImage());
    const { result } = await run(content([image('src-3', 'x')]), {
      pre,
      outline: snapshot(planned),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scene.sourceContentUnitIds).toBeUndefined();
    expect(result.scene.teachingStage).toBeUndefined();
    expect(result.scene.teachingSkills).toBeUndefined();
  });

  it('a quiz regenerates when only its plan carries source units', async () => {
    const pre = {
      ...withoutKeptFields(preImage()),
      type: 'quiz',
      content: { type: 'quiz', questions: [{ id: 'q1', type: 'short_answer', question: 'س' }] },
    } as unknown as AppScene;
    const { result } = await run(QUESTIONS, {
      pre,
      outline: snapshot({
        ...planned,
        type: 'quiz',
        quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
        suggestedImageIds: undefined,
        visualPlan: undefined,
        slideType: undefined,
        contentRole: undefined,
      }),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.scene.sourceContentUnitIds).toBeUndefined();
  });

  // A regeneration never synthesizes audio: on a package that uses TTS its new
  // narration is marked, so the reviewer is offered "Regenerate audio".
  const voicedNeighbour = {
    ...preImage(),
    id: 'scene-2',
    order: 2,
    actions: [
      {
        id: 'v1',
        type: 'speech',
        text: SAUDI,
        audioId: `/api/classroom-media/${STAGE_ID}/audio/tts-v1-abc.mp3`,
      },
    ],
  } as unknown as AppScene;

  it('on a voiced package, a regenerated slide carries the audio mark', async () => {
    const pre = preImage();
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre, voicedNeighbour],
      stage,
      outlineSnapshot: snapshot(),
      instruction: INSTRUCTION,
      aiCallFor: model(content([image('src-3', 'x')])).aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scene.generationIssues).toEqual([
      {
        code: 'NARRATION_AUDIO_FAILED',
        message:
          'narration audio could not be generated for 1 of 1 spoken line(s); students will not hear the teacher voice there',
      },
    ]);
  });

  it('on a voiced package, a regenerated quiz replaces its old marks with the audio mark', async () => {
    const pre = {
      ...preImage(),
      type: 'quiz',
      content: { type: 'quiz', questions: [{ id: 'q1', type: 'short_answer', question: 'س' }] },
      generationIssues: [{ code: 'NARRATION_AUDIO_FAILED', message: 'old' }],
    } as unknown as AppScene;
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre, voicedNeighbour],
      stage,
      outlineSnapshot: snapshot({
        type: 'quiz',
        quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
        suggestedImageIds: undefined,
        visualPlan: undefined,
        slideType: undefined,
        contentRole: undefined,
      }),
      instruction: INSTRUCTION,
      aiCallFor: model(QUESTIONS).aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scene.generationIssues).toHaveLength(1);
    expect(result.scene.generationIssues![0]).toMatchObject({ code: 'NARRATION_AUDIO_FAILED' });
    expect(result.scene.generationIssues![0]!.message).toContain('1 of 1 spoken line(s)');
  });

  it('a legacy Scene without outlineId keeps none', async () => {
    const { outlineId: _id, ...legacy } = preImage() as AppScene & { outlineId?: string };
    const { result } = await run(content([image('src-3', 'x')]), {
      pre: legacy as AppScene,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.scene.outlineId).toBeUndefined();
  });
});

describe('regenerateOneScene — AT-I book images', () => {
  it('src-3 round-trips to exactly its serving path', async () => {
    const { result } = await run(content([image('src-3', 'x')]));
    expect(result.ok).toBe(true);
    if (result.ok) expect(imageSrcs(result.scene)).toEqual([SRC_3]);
  });

  it('with two authorized visuals, keeping only one passes', async () => {
    const outline = snapshot({ suggestedImageIds: ['src-3', 'src-7'] });
    const { result } = await run(content([image('src-7', 'x')]), { outline });
    expect(result.ok).toBe(true);
    if (result.ok) expect(imageSrcs(result.scene)).toEqual([SRC_7]);
  });

  it('swapping to an unassigned src-7 removes it → ORIENTATION_VISUAL_MISSING', async () => {
    const { result } = await run(content([image('src-7', 'x')]));
    expect(result).toMatchObject({ ok: false, code: 'ORIENTATION_VISUAL_MISSING' });
  });

  it('a fabricated https image is removed; the slide passes while an authorized visual remains', async () => {
    const { result } = await run(content([image('src-3', 'x'), image(FOREIGN, 'y')]));
    expect(result.ok).toBe(true);
    if (result.ok) expect(imageSrcs(result.scene)).toEqual([SRC_3]);
  });

  it('a gen_img placeholder is removed: passes beside an authorized visual, fails alone', async () => {
    const kept = await run(content([image('src-3', 'x'), image('gen_img_1', 'y')]));
    expect(kept.result.ok).toBe(true);
    if (kept.result.ok) expect(imageSrcs(kept.result.scene)).toEqual([SRC_3]);
    const alone = await run(content([image('gen_img_1', 'y')]));
    expect(alone.result).toMatchObject({ ok: false, code: 'ORIENTATION_VISUAL_MISSING' });
  });

  it('no resolvable suggested id → SOURCE_VISUAL_UNRESOLVED with zero model calls', async () => {
    const { result, prompts } = await run(content([]), {
      outline: snapshot({ suggestedImageIds: ['src-99'] }),
    });
    expect(result).toMatchObject({ ok: false, code: 'SOURCE_VISUAL_UNRESOLVED' });
    expect(prompts).toHaveLength(0);
  });

  it('a textbook-visual slide whose canvas keeps only a non-textbook image → ORIENTATION_VISUAL_MISSING', async () => {
    const pre = preImage([image(SRC_3), image(FOREIGN, 'img-foreign')]);
    const { result } = await run(content([image('img_1', 'y')]), { pre });
    expect(result).toMatchObject({ ok: false, code: 'ORIENTATION_VISUAL_MISSING' });
  });

  it('a slide without a visual plan keeps its non-textbook baseline image through the img_K mapping', async () => {
    const pre = preImage([image(FOREIGN, 'img-foreign')]);
    const outline = snapshot({ suggestedImageIds: undefined, visualPlan: undefined });
    const { result, prompts } = await run(content([image('img_1', 'y')]), { pre, outline });
    expect(result.ok).toBe(true);
    if (result.ok) expect(imageSrcs(result.scene)).toEqual([FOREIGN]);
    // The baseline the model saw referenced the id, not the URL.
    const user = prompts.find((prompt) => prompt.stage === 'scene-content:slide')!.user;
    expect(user).toContain('img_1');
  });

  it('lifting never puts a non-textbook image in assignedImages', () => {
    const lifted = liftSlideImages({
      canvas: { elements: [image(SRC_3), image(FOREIGN, 'f')] },
      sourceVisuals: snapshot().sourceVisuals,
      suggestedImageIds: ['src-3'],
      visualPlan: { mode: 'image' },
    });
    expect(lifted.ok).toBe(true);
    if (!lifted.ok) return;
    expect(lifted.lifted.assignedImages.map((entry) => entry.id)).toEqual(['src-3']);
    expect(lifted.lifted.imageMapping).toEqual({ 'src-3': SRC_3, img_1: FOREIGN });
    expect(lifted.lifted.baseline.elements.map((el) => (el as { src?: string }).src)).toEqual([
      'src-3',
      'img_1',
    ]);
  });

  it('no media-generation call runs', async () => {
    const media = await import('@/lib/server/classroom-media-generation');
    const spies = Object.keys(media)
      .filter((key) => typeof (media as Record<string, unknown>)[key] === 'function')
      .map((key) => vi.spyOn(media as Record<string, (...args: unknown[]) => unknown>, key));
    await run(content([image('src-3', 'x'), image('gen_img_1', 'y')]));
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

// Quran and hadith (quran-text-handling-rules-plan Q-4, Q-5, Q-7, Q-14).
describe('regenerateOneScene — pinned Quran verses', () => {
  const VERSE = '﴿هُوَ الَّذِي أَنزَلَ عَلَيْكَ الْكِتَابَ مِنْهُ آيَاتٌ مُّحْكَمَاتٌ﴾';
  const verseText = (text: string, id = 'v1') => ({
    id,
    type: 'text',
    content: `<p>${text}</p>`,
    left: 60,
    top: 200,
    width: 400,
    height: 60,
    rotate: 0,
    defaultFontName: 'Tajawal',
    defaultColor: '#111',
  });
  const pinned = () =>
    ({
      ...snapshot(),
      sacredQuotes: [
        {
          kind: 'quran',
          sha256: createHash('sha256').update(VERSE, 'utf8').digest('hex'),
          sourceBlockId: '41',
          contentUnitId: 'cu-1',
          reference: 'سورة آل عمران الآية: 7',
          used: true,
        },
      ],
    }) as unknown as AppDocumentOutline;
  const withVerse = () => preImage([image(SRC_3), verseText(VERSE)]);

  it('gives the prompts the policy and the exact pinned verse, and keeps it', async () => {
    const reply = content([image('src-3', 'x'), { type: 'text', content: `<p>${VERSE}</p>` }]);
    const { result, prompts } = await run(reply, { pre: withVerse(), outline: pinned() });
    expect(result.ok).toBe(true);
    const contentPrompt = prompts.find((prompt) => prompt.stage === 'scene-content:slide')!;
    expect(contentPrompt.system).toContain('Quran and hadith (fixed rule)');
    expect(contentPrompt.user).toContain(VERSE);
    const actionsPrompt = prompts.find((prompt) => ACTIONS_PROMPT.test(prompt.system))!;
    expect(actionsPrompt.system).toContain('تأمّل الآية المعروضة');
  });

  it('refuses a regenerated slide that changes one letter of the verse', async () => {
    const changed = VERSE.replace('أَنزَلَ', 'أَنزَلْ');
    const reply = content([image('src-3', 'x'), { type: 'text', content: `<p>${changed}</p>` }]);
    const { result } = await run(reply, { pre: withVerse(), outline: pinned() });
    expect(result).toMatchObject({ ok: false, code: 'SACRED_TEXT_ALTERED' });
  });

  it('replaces narration that reads the verse with the owner line', async () => {
    const reply = content([image('src-3', 'x'), { type: 'text', content: `<p>${VERSE}</p>` }]);
    const { result } = await run(reply, {
      pre: withVerse(),
      outline: pinned(),
      speech: `${SAUDI} قال تعالى: ${VERSE}`,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const spoken = result.scene.actions?.find((action) => action.type === 'speech')?.text ?? '';
    expect(spoken).toContain('تأمّل الآية المعروضة');
    expect(spoken).not.toMatch(/[﴾﴿]/);
  });

  it('H-2: a regenerated g5.v8 exercise slide drops its verse item, shown and spoken', async () => {
    const outline = {
      ...pinned(),
      outlines: [{ ...pinned().outlines[0]!, sourceContentUnitIds: ['ex-1'] }],
    } as AppDocumentOutline;
    const reply = content([
      image('src-3', 'x'),
      { type: 'text', content: `<p>1) بيت الشعر الأول</p><p>2) ${VERSE}</p>` },
    ]);
    const speech = `${SAUDI} قال تعالى: ${VERSE}`;
    const shownOf = (scene: AppScene) =>
      JSON.stringify(scene.content.type === 'slide' ? scene.content.canvas.elements : []);

    const { result } = await run(reply, {
      pre: withVerse(),
      outline,
      speech,
      teachingModel: { key: 'g5', version: 'g5.v8' },
      sacredExerciseUnitIds: ['ex-1'],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(shownOf(result.scene)).toContain('بيت الشعر الأول');
    expect(shownOf(result.scene)).not.toMatch(/[﴾﴿]/);
    const spoken = (result.scene.actions ?? [])
      .filter((action) => action.type === 'speech')
      .map((action) => (action as { text: string }).text)
      .join(' ');
    expect(spoken).not.toMatch(/[﴾﴿]/);
    expect(spoken).not.toContain('تأمّل الآية المعروضة');

    // Without the book's exercise units (or before g5.v8) the verse stays.
    const kept = await run(reply, {
      pre: withVerse(),
      outline,
      speech,
      teachingModel: { key: 'g5', version: 'g5.v7' },
      sacredExerciseUnitIds: ['ex-1'],
    });
    expect(kept.result.ok).toBe(true);
    if (kept.result.ok) expect(shownOf(kept.result.scene)).toMatch(/﴿/);
  });

  it('leaves a package without pins unchanged', async () => {
    const { prompts } = await run(content([image('src-3', 'x')]));
    for (const prompt of prompts) expect(prompt.system).not.toContain('Quran and hadith');
  });
});

describe('regenerateOneScene — a lesson part moved between slides (owner, 14 Nov 2026)', () => {
  async function runMove(
    sourceContentUnitIds: string[],
    options: { narrationOnly?: boolean; pre?: AppScene } = {},
  ) {
    const pre = options.pre ?? preImage();
    const stub = model(content([image('src-3', 'x')]));
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot(),
      instruction: INSTRUCTION,
      sourceContentUnitIds,
      ...(options.narrationOnly ? { narrationOnly: true } : {}),
      aiCallFor: stub.aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    return { result, prompts: stub.prompts };
  }

  it('the rewritten slide carries the new part list, and every other kept field stays', async () => {
    const { result } = await runMove(['cu-1', 'cu-9']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scene.sourceContentUnitIds).toEqual(['cu-1', 'cu-9']);
    expect(result.scene.id).toBe(preImage().id);
    expect(result.scene.learningObjectives).toEqual(preImage().learningObjectives);
  });

  it('the narration model gets the move directive too, so the narration follows the move', async () => {
    const { result, prompts } = await runMove(['cu-1', 'cu-9']);
    expect(result.ok).toBe(true);
    const narration = prompts.filter((prompt) => ACTIONS_PROMPT.test(prompt.system));
    expect(narration.length).toBeGreaterThan(0);
    expect(narration.some((prompt) => prompt.user.includes('INSTRUCTION-MARK'))).toBe(true);
  });

  it('is refused for a narration-only run before any model call', async () => {
    const { result, prompts } = await runMove(['cu-1', 'cu-9'], { narrationOnly: true });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('SCENE_TYPE_NOT_REGENERABLE');
    expect(prompts).toHaveLength(0);
  });

  it('a re-planned slide is built fresh from its plan, never from the old slide, and keeps its place and classification', async () => {
    const pre = preImage();
    const stub = model(content([]));
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot(),
      instruction: INSTRUCTION,
      sourceContentUnitIds: ['cu-9'],
      // The planner's own place and classification must never reach the slide.
      replannedOutline: {
        id: 'planned-id',
        type: 'slide',
        order: 99,
        title: 'خطة جديدة',
        description: 'PLANNED-DESCRIPTION',
        keyPoints: ['PLANNED-POINT'],
        slideType: 'section',
        contentRole: 'summary',
        contentKind: 'procedure',
        teachingStage: { key: 'close', flowIndex: 9 },
        suggestedImageIds: [],
        mediaGenerations: [{ type: 'image', prompt: 'p', elementId: 'gen_img_1' }],
      } as never,
      aiCallFor: stub.aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const contentPrompt = stub.prompts.find((prompt) => prompt.stage === 'scene-content:slide');
    expect(contentPrompt?.user).toContain('PLANNED-POINT');
    expect(contentPrompt?.user).not.toContain('EDIT MODE');
    // The old slide's key point, description and image never reach the model or the slide.
    expect(contentPrompt?.user).not.toContain('Explain patterns');
    expect(imageSrcs(result.scene)).toEqual([]);
    const scene = result.scene;
    expect(scene.id).toBe(pre.id);
    // A move renames nothing: the slide keeps its own title, not the plan's.
    expect(scene.title).toBe(pre.title);
    expect(contentPrompt?.user).not.toContain('خطة جديدة');
    expect(scene.order).toBe(pre.order);
    expect(scene.outlineId).toBe('o1');
    expect(scene.teachingStage).toBeUndefined();
    expect(scene.sourceContentUnitIds).toEqual(['cu-9']);
    expect(scene.learningObjectives).toEqual(pre.learningObjectives);
    if (scene.content.type !== 'slide') throw new Error('slide');
    expect(scene.content.contentRole).toBe('example');
    expect(scene.content.canvas.type).toBe('content');
  });

  it('the invariant check expects the requested list, and only then', async () => {
    const { regenerationInvariantViolations } =
      await import('@/lib/server/teaching-package/regenerate-one-scene');
    const pre = preImage();
    const moved = { ...pre, sourceContentUnitIds: ['cu-1', 'cu-9'] } as AppScene;
    expect(regenerationInvariantViolations(pre, moved)).toEqual(['sourceContentUnitIds']);
    expect(regenerationInvariantViolations(pre, moved, ['cu-1', 'cu-9'])).toEqual([]);
    expect(regenerationInvariantViolations(pre, pre, ['cu-1', 'cu-9'])).toEqual([
      'sourceContentUnitIds',
    ]);
  });

  it('a slide never gains, changes or loses its classification', async () => {
    const { regenerationInvariantViolations } =
      await import('@/lib/server/teaching-package/regenerate-one-scene');
    const pre = preImage();
    if (pre.content.type !== 'slide') throw new Error('slide');
    const { contentRole: _role, contentKind: _kind, ...unclassified } = pre.content;
    const blank = {
      ...pre,
      content: { ...unclassified, canvas: { ...pre.content.canvas, type: undefined } },
    } as unknown as AppScene;
    expect(regenerationInvariantViolations(blank, pre)).toEqual(['canvas.type', 'contentRole']);
    expect(regenerationInvariantViolations(pre, blank)).toEqual(['canvas.type', 'contentRole']);
    const reclassified = {
      ...pre,
      content: {
        ...pre.content,
        contentRole: 'summary',
        canvas: { ...pre.content.canvas, type: 'cover' },
      },
    } as unknown as AppScene;
    expect(regenerationInvariantViolations(pre, reclassified)).toEqual([
      'canvas.type',
      'contentRole',
    ]);
  });

  // Owner, 26 Nov 2026: «Regenerate» on an «Untitled slide» a teacher added failed every
  // time — the page has no outline, and the order fallback gave it the plan of the
  // slide that used to sit at its order.
  it('a page a teacher added never takes another slide’s plan', async () => {
    const { ownPlanSnapshot } = await import('@/lib/server/agent-runtime/generation-tools');
    const planned = { ...preImage(), id: 'scene-planned', order: 2 } as AppScene;
    const blankSlide = {
      id: 'scene-blank',
      stageId: STAGE_ID,
      order: 1,
      title: 'Untitled slide',
      type: 'slide',
      createdAt: 1,
      updatedAt: 1,
      content: {
        type: 'slide',
        canvas: {
          id: 'canvas-blank',
          viewportSize: 1000,
          viewportRatio: 0.5625,
          theme: (preImage().content as { canvas: { theme: unknown } }).canvas.theme,
          elements: [],
        },
      },
      actions: [],
    } as unknown as AppScene;
    // The order-1 plan belongs to the slide that now sits at order 2.
    const own = ownPlanSnapshot(blankSlide, snapshot(), [blankSlide, planned]);
    expect(own?.outlines).toEqual([]);
    const { result, prompts } = await run(content([]), {
      pre: blankSlide,
      others: [planned],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    if (result.scene.content.type !== 'slide') throw new Error('slide');
    expect(result.scene.content.contentRole).toBeUndefined();
    expect(result.scene.content.canvas.type).toBeUndefined();
    expect(result.scene.content.canvas.elements.length).toBeGreaterThan(0);
    expect(result.scene.outlineId).toBeUndefined();
    expect(prompts.map((prompt) => prompt.user).join('\n')).not.toContain(
      'Explain patterns from the figure.',
    );
    // Review 2: the slide at that order was deleted and its plan stayed behind — the
    // page still takes no plan (the remaining slide owns another plan).
    const otherPlan = { ...planned, outlineId: 'o2' } as AppScene;
    expect(ownPlanSnapshot(blankSlide, snapshot(), [blankSlide, otherPlan])?.outlines).toEqual([]);
    const leftover = await run(content([]), { pre: blankSlide, others: [otherPlan] });
    expect(leftover.result.ok).toBe(true);
    // A legacy Stage (no Scene carries an outline id) keeps the order fallback.
    const legacyOther = { ...planned, outlineId: undefined } as AppScene;
    expect(
      ownPlanSnapshot(blankSlide, snapshot(), [blankSlide, legacyOther])?.outlines,
    ).toHaveLength(1);
  });
});

// g5.v11 (review findings 1 and 2): a regenerated attempt is checked against the pinned
// guide like the run's, and its narration writer never reads the hidden key.
describe('regenerateOneScene — g5.v11 attempt', () => {
  const V11 = { key: 'g5', version: 'g5.v11' };
  const book = {
    templateVersionId: '3',
    rules: [],
    units: [
      {
        contentUnitId: '6234',
        kind: 'UNDERSTANDING_CHECK',
        element: 'try_it' as const,
        required: true,
        partIndex: 1,
      },
    ],
  };
  const guideAnswers = guideAnswerContextOf({
    teachingModel: V11,
    snapshot: {
      bookStructure: book,
      teacherGuide: {
        guideId: 'tg-1',
        items: [
          {
            contentUnitId: '6234',
            label: '1A',
            status: 'approved',
            answer: { type: 'number', value: 12 },
          },
        ],
      },
    },
    units: [{ unitId: '6234', normalizedText: '1A) الأعداد 3، 6، 9 … ما الحد التالي؟' }],
    language: 'ar',
  })!;
  const outline: AppDocumentOutline = {
    ...snapshot(),
    outlines: [
      {
        id: 'o0',
        order: 1,
        type: 'slide',
        title: 'جرّب',
        description: 'Try it.',
        keyPoints: ['1A) ما الحد التالي؟'],
        slideType: 'content',
        contentRole: 'check_understanding',
        sourceContentUnitIds: ['6234'],
      },
      {
        id: 'o0-attempt',
        order: 2,
        type: 'quiz',
        title: 'جرّب بنفسك',
        description: 'Practice attempt.\n\nHIDDEN ANSWER KEY (g5.v11): the answers\n- item 1A: 12',
        keyPoints: ['1A) ما الحد التالي؟'],
        sourceContentUnitIds: ['6234'],
        quizConfig: { questionCount: 1, difficulty: 'easy', questionTypes: ['single'] },
      },
    ],
  } as unknown as AppDocumentOutline;
  const pre = {
    ...preImage(),
    outlineId: 'o0-attempt',
    type: 'quiz',
    title: 'جرّب بنفسك',
    sourceContentUnitIds: ['6234'],
    content: { type: 'quiz', questions: [{ id: 'q', type: 'single', question: 'ما التالي؟' }] },
  } as unknown as AppScene;
  const quizReply = (keyed: string) =>
    JSON.stringify([
      {
        type: 'single',
        question: 'الأعداد 3، 6، 9 … ما الحد التالي؟',
        options: [
          { value: 'A', label: '11' },
          { value: 'B', label: '12' },
          { value: 'C', label: '15' },
        ],
        answer: [keyed],
      },
    ]);

  it('regenerates a wrongly keyed attempt once with a correction, never giving the narration its key', async () => {
    const prompts: Array<{ stage: string; system: string; user: string }> = [];
    const aiCallFor = (stageLabel: string) => async (system: string, user: string) => {
      prompts.push({ stage: stageLabel, system, user });
      if (ACTIONS_PROMPT.test(system)) return JSON.stringify([{ type: 'text', content: SAUDI }]);
      return quizReply(user.includes('CORRECTION (checked final answers') ? 'B' : 'C');
    };
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: outline,
      instruction: INSTRUCTION,
      teachingModel: V11,
      guideAnswers,
      aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.scene.content.type !== 'quiz') throw new Error('quiz');
    expect(result.scene.content.questions[0]!.answer).toEqual(['B']);
    const content = prompts.filter((prompt) => prompt.stage === 'scene-content:quiz');
    expect(content).toHaveLength(2);
    expect(content[0]!.user).toContain('HIDDEN ANSWER KEY');
    const narration = prompts.filter((prompt) => ACTIONS_PROMPT.test(prompt.system));
    expect(narration.length).toBeGreaterThan(0);
    for (const prompt of narration) expect(prompt.user).not.toContain('HIDDEN ANSWER KEY');
  });

  // Owner, 17 Nov 2026: the attempt's engine-written question is never the model's to
  // rewrite; it comes back after the model's questions under the same id.
  it('keeps the written question of a proof item, out of the model’s hands', async () => {
    const PROOF = 'MODEL-PROOF الفرق ثابت.';
    const withProof = guideAnswerContextOf({
      teachingModel: V11,
      snapshot: {
        bookStructure: book,
        teacherGuide: {
          guideId: 'tg-1',
          items: [
            {
              contentUnitId: '6234',
              label: '1A',
              status: 'approved',
              answer: { type: 'number', value: 12 },
            },
            {
              contentUnitId: '6234',
              label: '1B',
              status: 'reference',
              modelAnswer: { kind: 'proof', text: PROOF },
            },
          ],
        },
      },
      units: [
        {
          unitId: '6234',
          normalizedText: '1A) الأعداد 3، 6، 9 … ما الحد التالي؟\n1B) أثبِتْ أنّ الفرقَ ثابتٌ.',
        },
      ],
      language: 'ar',
    })!;
    const solved = {
      ...outline,
      outlines: [
        ...outline.outlines,
        {
          id: 'o-sol',
          order: 3,
          type: 'slide',
          title: 'الحل',
          description: 'Solve it.',
          keyPoints: ['نحل'],
          slideType: 'content',
          contentRole: 'worked_example',
          sourceContentUnitIds: ['6234'],
        },
      ],
    } as unknown as AppDocumentOutline;
    const id = guideWrittenQuestionId('tg-1', { contentUnitId: '6234', label: '1B' });
    const stale = { id, type: 'short_answer', question: 'OLD-WRITTEN-STEM', points: 2 };
    const written = {
      ...pre,
      content: {
        type: 'quiz',
        questions: [...(pre.content as unknown as { questions: unknown[] }).questions, stale],
      },
    } as unknown as AppScene;
    const prompts: Array<{ stage: string; system: string; user: string }> = [];
    const aiCallFor = (stageLabel: string) => async (system: string, user: string) => {
      prompts.push({ stage: stageLabel, system, user });
      if (ACTIONS_PROMPT.test(system)) return JSON.stringify([{ type: 'text', content: SAUDI }]);
      return quizReply('B');
    };
    const result = await regenerateOneScene({
      scene: written,
      scenes: [written],
      stage,
      outlineSnapshot: solved,
      instruction: INSTRUCTION,
      teachingModel: V11,
      guideAnswers: withProof,
      aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.scene.content.type !== 'quiz') throw new Error('quiz');
    const questions = result.scene.content.questions;
    expect(questions).toHaveLength(2);
    expect(questions[0]!.answer).toEqual(['B']);
    expect(questions[1]).toEqual({
      id,
      type: 'short_answer',
      question: 'اكتب البرهان بنفسك خطوةً بخطوة، مع سبب كل خطوة:\nأثبِتْ أنّ الفرقَ ثابتٌ.',
      hasAnswer: false,
      points: 2,
    });
    const content = prompts.filter((prompt) => prompt.stage === 'scene-content:quiz');
    for (const prompt of content) {
      expect(prompt.user).not.toContain('OLD-WRITTEN-STEM');
      expect(prompt.user).not.toContain(id);
    }
    expect(JSON.stringify(prompts)).not.toContain('MODEL-PROOF');
    expect(JSON.stringify(result.scene)).not.toContain('MODEL-PROOF');
  });

  // The check's try-it slide, before the slide under test (re-review finding 1).
  const tryOutline = {
    id: 'o0',
    order: 0,
    type: 'slide',
    title: 'جرّب',
    description: 'Try it.',
    keyPoints: ['1A) ما الحد التالي؟'],
    slideType: 'content',
    contentRole: 'check_understanding',
    sourceContentUnitIds: ['6234'],
  };
  const withTry = (overrides: Record<string, unknown>): AppDocumentOutline => {
    const base = snapshot({ suggestedImageIds: undefined, visualPlan: undefined, ...overrides });
    return { ...base, outlines: [tryOutline, ...base.outlines] } as unknown as AppDocumentOutline;
  };

  it('regenerates a solution slide once with a correction when its final line disagrees', async () => {
    const solutionOutline = withTry({
      contentRole: 'worked_example',
      sourceContentUnitIds: ['6234'],
    });
    const solutionPre = {
      ...preImage([]),
      content: { ...preImage([]).content, contentRole: 'worked_example' },
      sourceContentUnitIds: ['6234'],
    } as unknown as AppScene;
    const line = (value: number) => ({
      type: 'text',
      content: `<p>الإجابة (1A): ${value}</p>`,
      left: 60,
      top: 200,
      width: 400,
      height: 60,
    });
    const prompts: Array<{ stage: string; user: string }> = [];
    const aiCallFor = (stageLabel: string) => async (system: string, user: string) => {
      prompts.push({ stage: stageLabel, user });
      if (ACTIONS_PROMPT.test(system)) return JSON.stringify([{ type: 'text', content: SAUDI }]);
      return content([line(user.includes('CORRECTION (checked final answers') ? 12 : 13)]);
    };
    const result = await regenerateOneScene({
      scene: solutionPre,
      scenes: [solutionPre],
      stage,
      outlineSnapshot: solutionOutline,
      instruction: INSTRUCTION,
      teachingModel: V11,
      guideAnswers,
      aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.scene.content.type !== 'slide') throw new Error('slide');
    const slides = prompts.filter((prompt) => prompt.stage === 'scene-content:slide');
    expect(slides).toHaveLength(2);
    expect(slides[1]!.user).toContain('CORRECTION (checked final answers');
    // The lesson's digit style applies after the check («١٢» is 12).
    expect(JSON.stringify(result.scene.content.canvas.elements)).toMatch(
      /الإجابة \(1A\): (?:12|١٢)</u,
    );
  });

  // Owner, 17 Nov 2026: a reference item's model answer reaches the solution slide's
  // writer (after the try), never the try-it slide's.
  it('gives a solution slide’s writer the guide model answer, never the try-it slide’s', async () => {
    const PROOF = 'نفرض أن الفرق ثابت 3،\nإذن كل حد يزيد 3.';
    const withModel = guideAnswerContextOf({
      teachingModel: V11,
      snapshot: {
        bookStructure: book,
        teacherGuide: {
          guideId: 'tg-1',
          items: [
            {
              contentUnitId: '6234',
              label: '1A',
              status: 'approved',
              answer: { type: 'number', value: 12 },
            },
            {
              contentUnitId: '6234',
              label: '1B',
              status: 'reference',
              modelAnswer: { kind: 'proof', text: PROOF },
            },
          ],
        },
      },
      units: [
        {
          unitId: '6234',
          normalizedText: '1A) الأعداد 3، 6، 9 … ما الحد التالي؟\n1B) أثبت أن الفرق ثابت.',
        },
      ],
      language: 'ar',
    })!;
    expect(withModel.resolved.modelAnswers.map((item) => item.display)).toEqual(['1B']);
    const run = async (scene: AppScene, snapshotOutline: AppDocumentOutline, reply: string) => {
      const prompts: Array<{ stage: string; user: string }> = [];
      const aiCallFor = (stageLabel: string) => async (system: string, user: string) => {
        prompts.push({ stage: stageLabel, user });
        if (ACTIONS_PROMPT.test(system)) return JSON.stringify([{ type: 'text', content: SAUDI }]);
        return content([
          { type: 'text', content: `<p>${reply}</p>`, left: 60, top: 200, width: 400, height: 60 },
        ]);
      };
      const result = await regenerateOneScene({
        scene,
        scenes: [scene],
        stage,
        outlineSnapshot: snapshotOutline,
        instruction: INSTRUCTION,
        teachingModel: V11,
        guideAnswers: withModel,
        aiCallFor,
        registerPolicy: policy,
        refuseFallbackActions: true,
        now: () => 42,
      });
      expect(result.ok).toBe(true);
      return prompts.filter((prompt) => prompt.stage === 'scene-content:slide');
    };
    const solution = await run(
      {
        ...preImage([]),
        content: { ...preImage([]).content, contentRole: 'worked_example' },
        sourceContentUnitIds: ['6234'],
      } as unknown as AppScene,
      withTry({ contentRole: 'worked_example', sourceContentUnitIds: ['6234'] }),
      'الإجابة (1A): 12',
    );
    expect(solution).toHaveLength(1);
    expect(solution[0]!.user).toContain('GUIDE MODEL ANSWERS (g5.v11)');
    expect(solution[0]!.user).toContain('  نفرض أن الفرق ثابت 3،');
    const tryIt = await run(
      {
        ...preImage([]),
        content: { ...preImage([]).content, contentRole: 'check_understanding' },
        sourceContentUnitIds: ['6234'],
      } as unknown as AppScene,
      snapshot({
        suggestedImageIds: undefined,
        visualPlan: undefined,
        contentRole: 'check_understanding',
        sourceContentUnitIds: ['6234'],
      }),
      'ما الحد التالي؟',
    );
    expect(tryIt.length).toBeGreaterThan(0);
    for (const prompt of tryIt) {
      expect(prompt.user).not.toContain('GUIDE MODEL ANSWERS');
      expect(prompt.user).not.toContain('نفرض أن الفرق ثابت 3');
    }
  });

  const tryPre = (units: string[]) =>
    ({
      ...preImage([]),
      content: { ...preImage([]).content, contentRole: 'check_understanding' },
      sourceContentUnitIds: units,
    }) as unknown as AppScene;
  const textLine = (text: string) => ({
    type: 'text',
    content: `<p>${text}</p>`,
    left: 60,
    top: 200,
    width: 400,
    height: 60,
  });

  it('re-review finding 5c: keeps the slide as it was when the regenerated try still states the answer', async () => {
    const prompts: string[] = [];
    const aiCallFor = (stageLabel: string) => async (system: string) => {
      prompts.push(stageLabel);
      if (ACTIONS_PROMPT.test(system)) return JSON.stringify([{ type: 'text', content: SAUDI }]);
      return content([textLine('الحد التالي هو 12')]);
    };
    const pre = tryPre(['6234']);
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot({
        contentRole: 'check_understanding',
        sourceContentUnitIds: ['6234'],
        suggestedImageIds: undefined,
        visualPlan: undefined,
      }),
      instruction: INSTRUCTION,
      teachingModel: V11,
      guideAnswers,
      aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('SCENE_CONTENT_GENERATION_FAILED');
    expect(result.details).toEqual({ failure: 'GUIDE_ANSWER_LEAK' });
    // First, then once with the leak correction; never a narration for the leaking slide.
    expect(prompts.filter((stageLabel) => stageLabel === 'scene-content:slide')).toHaveLength(2);
    expect(prompts).not.toContain('scene-actions');
  });

  it('re-review finding 3: a moved part is checked against its NEW units', async () => {
    const prompts: Array<{ stage: string; user: string }> = [];
    const aiCallFor = (stageLabel: string) => async (system: string, user: string) => {
      prompts.push({ stage: stageLabel, user });
      if (ACTIONS_PROMPT.test(system)) return JSON.stringify([{ type: 'text', content: SAUDI }]);
      return content([
        textLine(user.includes('BEFORE the learner') ? 'ما الحد التالي؟' : 'الحد التالي هو 12'),
      ]);
    };
    // The stored plan cites another unit; the move brings the check's unit onto it.
    const pre = tryPre(['cu-1']);
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot({
        contentRole: 'check_understanding',
        sourceContentUnitIds: ['cu-1'],
        suggestedImageIds: undefined,
        visualPlan: undefined,
      }),
      instruction: INSTRUCTION,
      sourceContentUnitIds: ['6234'],
      teachingModel: V11,
      guideAnswers,
      aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    const slides = prompts.filter((prompt) => prompt.stage === 'scene-content:slide');
    expect(slides).toHaveLength(2);
    expect(slides[1]!.user).toContain("BEFORE the learner's try of item 1A");
  });

  // GTP fix-plan V1.1 F4-review m2 (g5.v16): the guide-leak re-narration settles its activity
  // gate WITHOUT a second re-ask: the leaking activity leaves at once, the speech stays.
  // Before: a third narration call.
  it('F4-review m2: the guide-leak re-narration is gated without a re-ask', async () => {
    const leakingActivity = {
      id: 'act',
      type: 'activity',
      pattern: 'understanding_check',
      prompt: 'الجواب 5 ، اكتبه',
      inputType: 'numeric',
      evaluation: 'deterministic',
      key: { kind: 'numeric', value: '5' },
    };
    let calls = 0;
    const generateActions = vi.fn(async () =>
      ++calls === 1
        ? [{ id: 'sp', type: 'speech', text: 'الحد التالي هو 12' }]
        : [{ id: 'sp', type: 'speech', text: SAUDI }, structuredClone(leakingActivity)],
    );
    const aiCallFor = () => async () => content([textLine('ما الحد التالي؟')]);
    const pre = tryPre(['6234']);
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot({
        contentRole: 'check_understanding',
        sourceContentUnitIds: ['6234'],
        suggestedImageIds: undefined,
        visualPlan: undefined,
      }),
      instruction: INSTRUCTION,
      teachingModel: { key: 'g5', version: 'g5.v16' },
      guideAnswers,
      aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      generateActions: generateActions as never,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The first narration, then the guide-leak re-ask; never a gate re-ask on top.
    expect(generateActions).toHaveBeenCalledTimes(2);
    expect((result.scene.actions ?? []).some((action) => action.type === 'activity')).toBe(false);
  });

  it('is unchanged without the pinned guide (g5.v10): one content call', async () => {
    const prompts: string[] = [];
    const aiCallFor = (stageLabel: string) => async (system: string) => {
      prompts.push(stageLabel);
      if (ACTIONS_PROMPT.test(system)) return JSON.stringify([{ type: 'text', content: SAUDI }]);
      return quizReply('C');
    };
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: outline,
      instruction: INSTRUCTION,
      teachingModel: { key: 'g5', version: 'g5.v10' },
      aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    expect(prompts.filter((stageLabel) => stageLabel === 'scene-content:quiz')).toHaveLength(1);
  });
});

// Lesson 2-5 (17 Nov 2026, item 214 scenes 33 and 35): a regenerated exercise solution
// slide never poses its item's try beside the answer, and its title names what it solves.
describe('regenerateOneScene — g5.v11 exercise solution slide', () => {
  const V11 = { key: 'g5', version: 'g5.v11' };
  const solutionPre = (): AppScene => {
    const pre = preImage();
    return {
      ...pre,
      title: 'حل التمارين ٤–٦',
      content: { ...pre.content, contentRole: 'worked_example' },
    } as unknown as AppScene;
  };
  const solutionOutline = () =>
    snapshot({ title: 'حل التمارين ٤–٦', contentRole: 'worked_example' });
  const solved = (...lines: string[]) =>
    content([
      image(SRC_3),
      ...lines.map((line, index) => ({
        type: 'text',
        content: `<p>${line}</p>`,
        left: 60,
        top: 140 + index * 50,
        width: 400,
        height: 40,
      })),
    ]);

  it('keeps the slide as it was when the new one asks for a try beside the answer', async () => {
    const { result } = await run(
      solved(
        'تمرين 2 (س14 في كتابك): اكتب المعادلة ومثّلها بيانيًا قبل قراءة الحل.',
        'y = -7x - 4',
      ),
      { pre: solutionPre(), outline: solutionOutline(), teachingModel: V11 },
    );
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({
      details: { failure: 'TRY_ON_SOLUTION_SLIDE' },
    });
  });

  it('titles the slide by the exercises its new canvas solves', async () => {
    const { result } = await run(
      solved('حل التمارين 4–6', 'تمرين 4', '(س20 في كتابك)', 'y - 8 = 4(x + 4)'),
      {
        pre: solutionPre(),
        outline: solutionOutline(),
        teachingModel: V11,
      },
    );
    expect(result.ok).toBe(true);
    const scene = (result as { scene: AppScene }).scene;
    expect(scene.title).toBe('حل التمرين ٤');
  });

  it('is unchanged on g5.v10: no refusal, no retitle', async () => {
    const { result } = await run(
      solved('حل التمارين 4–6', 'تمرين 4 قبل قراءة الحل اكتب المعادلة', 'y - 8 = 4(x + 4)'),
      {
        pre: solutionPre(),
        outline: solutionOutline(),
        teachingModel: { key: 'g5', version: 'g5.v10' },
      },
    );
    expect(result.ok).toBe(true);
    expect((result as { scene: AppScene }).scene.title).toBe('حل التمارين ٤–٦');
  });
});

// GTP DG1-WP3 T4 (D-08 tested with the D-09 fix): a g5.v13 MATH one-slide check («تحقق من
// فهمك» taught on ONE worked_example slide) states its items, asks for a try, then solves.
// Its try line is the design, so a regenerated check is never refused for it; an exercise
// solution slide still is (lesson 2-5), now also for the canonical cue's wording.
describe('regenerateOneScene — g5.v13 MATH one-slide check (D-08 / D-09)', () => {
  const V13 = { key: 'g5', version: 'g5.v13' };
  const CANONICAL_CUE = 'وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل.';
  const workedPre = (title: string, unitId: string): AppScene => {
    const pre = preImage();
    return {
      ...pre,
      title,
      sourceContentUnitIds: [unitId],
      content: { ...pre.content, contentRole: 'worked_example' },
    } as unknown as AppScene;
  };
  const workedOutline = (title: string, unitId: string) =>
    snapshot({ title, contentRole: 'worked_example', sourceContentUnitIds: [unitId] });
  const solved = content([
    image(SRC_3),
    {
      type: 'text',
      content: '<p>اكتب معادلة المستقيم الذي ميله ٢ ومقطعه ٣.</p>',
      left: 60,
      top: 140,
      width: 400,
      height: 40,
    },
    { type: 'text', content: '<p>y = 2x + 3</p>', left: 60, top: 200, width: 400, height: 40 },
  ]);

  it('keeps a regenerated one-slide check whose narration asks for the try (canonical cue)', async () => {
    const { result } = await run(solved, {
      pre: workedPre('تحقق: الميل والمقطع', 'cu-check'),
      outline: workedOutline('تحقق: الميل والمقطع', 'cu-check'),
      teachingModel: V13,
      speech: `${SAUDI} ${CANONICAL_CUE}`,
      oneSlideCheckUnitIds: ['cu-check'],
    });
    expect(result.ok).toBe(true);
  });

  it('still refuses an exercise solution slide that asks for a try with the cue wording', async () => {
    const { result } = await run(solved, {
      pre: workedPre('حل التمرين ٤', 'cu-exercise'),
      outline: workedOutline('حل التمرين ٤', 'cu-exercise'),
      teachingModel: V13,
      speech: `${SAUDI} ${CANONICAL_CUE}`,
      oneSlideCheckUnitIds: ['cu-check'],
    });
    expect(result.ok).toBe(false);
    expect(result).toMatchObject({ details: { failure: 'TRY_ON_SOLUTION_SLIDE' } });
  });

  // Review m6: no retained run context (neither input): the stored check's own try line
  // proves it is a one-slide check, so its exemption is not lost.
  it('keeps a regenerated check without retained context when its stored narration asks for the try', async () => {
    const pre = workedPre('تحقق: الميل والمقطع', 'cu-check');
    (pre as unknown as { actions: unknown[] }).actions = [
      { id: 'a1', type: 'speech', text: `${SAUDI} ${CANONICAL_CUE}` },
    ];
    const { result } = await run(solved, {
      pre,
      outline: workedOutline('تحقق: الميل والمقطع', 'cu-check'),
      teachingModel: V13,
      speech: `${SAUDI} ${CANONICAL_CUE}`,
    });
    expect(result.ok).toBe(true);
  });

  it('without retained context, a worked example whose stored narration poses no try is still refused', async () => {
    const { result } = await run(solved, {
      pre: workedPre('حل التمرين ٤', 'cu-exercise'),
      outline: workedOutline('حل التمرين ٤', 'cu-exercise'),
      teachingModel: V13,
      speech: `${SAUDI} ${CANONICAL_CUE}`,
    });
    expect(result).toMatchObject({ details: { failure: 'TRY_ON_SOLUTION_SLIDE' } });
  });
});

// GTP DG2 C7 (g5.v16 only): a regenerated exercise solution slide is refused for a try
// the DG1-WP3 classifier's strong cue set recognises, not only for the fixed `TRY_PROMPT`
// wording; every pinned version keeps the fixed detector.
describe('regenerateOneScene — g5.v16 try on a solution slide (C7)', () => {
  const STOP_CUE = 'وقفوا الفيديو شوي.';
  const solutionPre = (): AppScene => {
    const pre = preImage();
    return {
      ...pre,
      title: 'حل التمرين ٤',
      sourceContentUnitIds: ['cu-exercise'],
      content: { ...pre.content, contentRole: 'worked_example' },
    } as unknown as AppScene;
  };
  const solved = content([
    image(SRC_3),
    { type: 'text', content: '<p>y = 2x + 3</p>', left: 60, top: 200, width: 400, height: 40 },
  ]);
  const regenerate = (version: string) =>
    run(solved, {
      pre: solutionPre(),
      outline: snapshot({
        title: 'حل التمرين ٤',
        contentRole: 'worked_example',
        sourceContentUnitIds: ['cu-exercise'],
      }),
      teachingModel: { key: 'g5', version },
      speech: `${SAUDI} ${STOP_CUE}`,
      oneSlideCheckUnitIds: ['cu-check'],
    });

  it('the stop cue is a strong classifier cue that the fixed TRY_PROMPT does not match', () => {
    expect(isStrongAttemptCue(STOP_CUE)).toBe(true);
    expect(asksForTry(STOP_CUE)).toBe(false);
  });

  it('refuses it on g5.v16 and keeps today’s result on g5.v15', async () => {
    const v16 = await regenerate('g5.v16');
    expect(v16.result).toMatchObject({ details: { failure: 'TRY_ON_SOLUTION_SLIDE' } });
    const v15 = await regenerate('g5.v15');
    expect(v15.result.ok).toBe(true);
  });
});

// GTP DG5 T1 (H-1): a regenerated narration passes the activity gate on g5.v16 only.
describe('regenerateOneScene — DG5 T1 activity gate', () => {
  const leaking = {
    id: 'act',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'الجواب 5 ، اكتبه',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '5' },
  };
  const physics = { ...stage, subjectCode: 'PHYSICS' } as unknown as AppStage;
  const regenerate = async (
    version: string,
    activity: Record<string, unknown> | null = leaking,
    preIssues?: Array<{ code: string; message: string }>,
  ) => {
    const generateActions = vi.fn(async () => [
      { id: 'sp', type: 'speech', text: SAUDI },
      ...(activity ? [activity] : []),
    ]);
    const pre = preIssues ? { ...preImage(), generationIssues: preIssues } : preImage();
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage: physics,
      outlineSnapshot: snapshot(),
      instruction: INSTRUCTION,
      teachingModel: { key: 'g5', version },
      narrationOnly: true,
      aiCallFor: model(content([image(SRC_3)])).aiCallFor,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'PHYSICS' }),
      refuseFallbackActions: true,
      generateActions: generateActions as never,
      now: () => 42,
    });
    const options = generateActions.mock.calls.map(
      (call) => (call as unknown as [unknown, unknown, unknown, Record<string, unknown>])[3],
    );
    return { result, options };
  };

  it('g5.v16: one re-ask with a codes-only note, then the activity leaves and the speech stays', async () => {
    const { result, options } = await regenerate('g5.v16');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(options).toHaveLength(2);
    expect(String(options[1]!.correctiveContext)).toContain('ACTIVITY_ANSWER_LEAK');
    expect(String(options[1]!.correctiveContext)).not.toContain('الجواب 5');
    expect((result.scene.actions ?? []).map((action) => action.type)).toEqual(['speech']);
  });

  // GTP fix-plan V1.1 C1-refusal (lead ruling 4): a required activity kept unscored on a
  // regenerated narration carries the blocking ACTIVITY_AUTHORITY_MISSING issue.
  it('g5.v16: a required activity still unscored after the re-ask marks the slide', async () => {
    const { result, options } = await regenerate('g5.v16', {
      id: 'req',
      type: 'activity',
      pattern: 'independent_application',
      prompt: 'طبّق ما تعلمته على مثال جديد.',
      inputType: 'free_text',
      evaluation: 'ack',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(options).toHaveLength(2);
    expect((result.scene.generationIssues ?? []).map((issue) => issue.code)).toContain(
      'ACTIVITY_AUTHORITY_MISSING',
    );
  });

  // GTP fix-plan V1.1 P4 Blocker 1 (supersedes C-review M3): an existing scene carrying
  // ACTIVITY_AUTHORITY_MISSING with no surviving activity stays blocked if regeneration still
  // omits a verified required task, and clears the block once a verified independent_application
  // activity is restored (unrelated issues like KEEP_ME are preserved either way).
  it('g5.v16: a pre-existing ACTIVITY_AUTHORITY_MISSING stays blocked without a verified required task and clears once restored', async () => {
    const stale = [
      { code: 'ACTIVITY_AUTHORITY_MISSING', message: 'old narration' },
      { code: 'KEEP_ME', message: 'unrelated' },
    ];
    const stillMissing = await regenerate('g5.v16', null, stale);
    expect(stillMissing.result.ok).toBe(true);
    if (!stillMissing.result.ok) return;
    const missingCodes = (stillMissing.result.scene.generationIssues ?? []).map(
      (issue) => issue.code,
    );
    expect(missingCodes).toContain('ACTIVITY_AUTHORITY_MISSING');
    expect(missingCodes).toContain('KEEP_ME');

    const restored = await regenerate(
      'g5.v16',
      {
        id: 'req-ok',
        type: 'activity',
        pattern: 'independent_application',
        prompt: 'كم يساوي 15 ÷ 3؟',
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value: '5' },
        authority: { source: 'calculation' },
      },
      stale,
    );
    expect(restored.result.ok).toBe(true);
    if (!restored.result.ok) return;
    const restoredCodes = (restored.result.scene.generationIssues ?? []).map((issue) => issue.code);
    expect(restoredCodes).not.toContain('ACTIVITY_AUTHORITY_MISSING');
    expect(restoredCodes).toContain('KEEP_ME');
  });

  // GTP fix-plan V1.1 F4-review M1: a removal that is ONLY a recheck that could never play
  // leaves the advisory ACTIVITY_RECHECK_DROPPED (never a block, no re-ask); the pre-image's
  // note belongs to its old narration and leaves with it.
  const recheck = {
    id: 'rk',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'كم يساوي 8 × 7؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '56' },
    conditional: { when: 'incorrect' },
  };
  it('F4-review M1: a recheck-only removal is the advisory note, with no re-ask and no block', async () => {
    const stale = [{ code: 'ACTIVITY_RECHECK_DROPPED', message: 'old narration' }];
    const { result, options } = await regenerate('g5.v16', recheck, stale);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(options).toHaveLength(1);
    expect((result.scene.actions ?? []).map((action) => action.type)).toEqual(['speech']);
    const notes = (result.scene.generationIssues ?? []).filter(
      (issue) => issue.code === 'ACTIVITY_RECHECK_DROPPED',
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]!.message).not.toBe('old narration');
    expect(slidesNeedingRegeneration([result.scene])).toEqual([]);
  });

  it('F4-review M1: a regenerated narration with no dropped recheck clears the old note', async () => {
    const stale = [{ code: 'ACTIVITY_RECHECK_DROPPED', message: 'old narration' }];
    const { result } = await regenerate('g5.v16', null, stale);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.scene.generationIssues ?? []).map((issue) => issue.code)).not.toContain(
      'ACTIVITY_RECHECK_DROPPED',
    );
  });

  // GTP fix-plan V1.1 F4-review m1: the gate's in-place drops and labels are recorded (the
  // mutating `check` probe used to hide them): a misplaced tag, an authored-ack practice
  // label, a leaking wrong-option rationale. The tag and the rationale are still dropped.
  const recording = async (activity: Record<string, unknown>, firstOnly = false) => {
    const recorded: string[] = [];
    let calls = 0;
    const generateActions = vi.fn(async () => [
      { id: 'sp', type: 'speech', text: SAUDI },
      // `firstOnly`: the re-asked narration has no activity (only the first had the drop).
      ...(firstOnly && calls++ > 0 ? [] : [structuredClone(activity)]),
    ]);
    const pre = preImage();
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage: physics,
      outlineSnapshot: snapshot(),
      instruction: INSTRUCTION,
      teachingModel: { key: 'g5', version: 'g5.v16' },
      narrationOnly: true,
      aiCallFor: model(content([image(SRC_3)])).aiCallFor,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'PHYSICS' }),
      refuseFallbackActions: true,
      generateActions: generateActions as never,
      onNarrationIssues: (codes) => void recorded.push(...codes),
      now: () => 42,
    });
    return { result, recorded, calls: generateActions.mock.calls.length };
  };
  it('F4-review m1: a dropped misplaced tag on a clean narration is recorded, no re-ask, and the tag is gone', async () => {
    const { result, recorded, calls } = await recording({
      id: 'tg',
      type: 'activity',
      pattern: 'prediction',
      prompt: 'ماذا تتوقع أن يحدث للماء عند تسخينه؟',
      inputType: 'choice',
      evaluation: 'ack',
      options: [
        { label: 'يغلي', value: 'o1', tag: 'guess' },
        { label: 'يتجمد', value: 'o2' },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(calls).toBe(1);
    expect(recorded).toEqual(['ACTIVITY_OPTION_TAG_DROPPED']);
    expect(JSON.stringify(result.scene.actions)).not.toContain('guess');
  });

  it('F4-review m1: an optional assessment authored ack records ACTIVITY_UNGRADED_PRACTICE', async () => {
    const { result, recorded, calls } = await recording({
      id: 'ak',
      type: 'activity',
      pattern: 'understanding_check',
      prompt: 'ما الذي يحدث للماء عند تسخينه؟',
      inputType: 'free_text',
      evaluation: 'ack',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(calls).toBe(1);
    expect(recorded).toEqual(['ACTIVITY_UNGRADED_PRACTICE']);
    const kept = (result.scene.actions ?? []).find((action) => action.type === 'activity');
    expect((kept as { practice?: string } | undefined)?.practice).toBe('ungraded');
  });

  it('F4-review m1: a wrong option rationale giving the answer away is recorded and dropped', async () => {
    const leaky = {
      id: 'lc',
      type: 'activity',
      pattern: 'understanding_check',
      prompt: 'أي قوة تبطئ حركة الجسم على الأرض؟',
      inputType: 'choice',
      evaluation: 'deterministic',
      options: [
        { label: 'الاحتكاك', value: 'A' },
        { label: 'الجاذبية', value: 'B', rationale: 'هذا خطأ، الصحيح هو (A).' },
      ],
      key: { kind: 'choice', values: ['A'] },
    };
    // The first narration's drop is recorded even when the re-asked one has no activity.
    const first = await recording(leaky, true);
    expect(first.result.ok).toBe(true);
    expect(first.calls).toBe(2);
    expect(first.recorded).toContain('ACTIVITY_OPTION_RATIONALE_DROPPED');
    // Safety unchanged: a kept activity never carries the leaking rationale.
    const { result, recorded } = await recording(leaky);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(recorded).toContain('ACTIVITY_OPTION_RATIONALE_DROPPED');
    expect(JSON.stringify(result.scene.actions)).not.toContain('الصحيح هو (A)');
  });

  it('g5.v15: no gate, one narration call', async () => {
    const { result, options } = await regenerate('g5.v15');
    expect(result.ok).toBe(true);
    expect(options).toHaveLength(1);
    expect(String(options[0]!.correctiveContext ?? '')).not.toContain('ACTIVITY_');
  });
});

// g5.v12 (W2.5, review LOW-1): a regenerated slide's canvas and narration get the v12
// opener guidance (`bookPartOpener`) exactly as the run does; g5.v11 never does.
describe('regenerateOneScene — g5.v12 bookPartOpener', () => {
  const spies = async () => {
    const generation = await import('@openmaic/generation');
    const contentSpy = vi.fn(generation.generateSceneContent);
    const actionsSpy = vi.fn(generation.generateSceneActions);
    return { contentSpy, actionsSpy };
  };
  const regenerate = async (
    teachingModel: { key: string; version: string },
    narrationOnly = false,
  ) => {
    const { contentSpy, actionsSpy } = await spies();
    const pre = preImage();
    const stub = model(content([image('src-3', 'x')]));
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot(),
      instruction: INSTRUCTION,
      teachingModel,
      ...(narrationOnly ? { narrationOnly: true } : {}),
      aiCallFor: stub.aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      generateContent: contentSpy as never,
      generateActions: actionsSpy as never,
      now: () => 42,
    });
    const optionsOf = (spy: { mock: { calls: unknown[][] } }, at: number) =>
      spy.mock.calls.map((call) => call[at] as Record<string, unknown>);
    return { result, content: optionsOf(contentSpy, 2), actions: optionsOf(actionsSpy, 3) };
  };
  const V12 = { key: 'g5', version: 'g5.v12' };
  const V11 = { key: 'g5', version: 'g5.v11' };

  it('a full regeneration: content and narration carry it on v12, never on v11', async () => {
    const v12 = await regenerate(V12);
    expect(v12.result).toMatchObject({ ok: true });
    expect(v12.content.length).toBeGreaterThan(0);
    expect(v12.actions.length).toBeGreaterThan(0);
    for (const options of [...v12.content, ...v12.actions]) {
      expect(options.bookPartOpener).toBe(true);
    }
    const v11 = await regenerate(V11);
    expect(v11.result).toMatchObject({ ok: true });
    expect(v11.content.length).toBeGreaterThan(0);
    expect(v11.actions.length).toBeGreaterThan(0);
    for (const options of [...v11.content, ...v11.actions]) {
      expect(options).not.toHaveProperty('bookPartOpener');
    }
  });

  it('a narration-only regeneration carries it on v12, never on v11', async () => {
    const v12 = await regenerate(V12, true);
    expect(v12.content).toEqual([]);
    expect(v12.actions.length).toBeGreaterThan(0);
    for (const options of v12.actions) expect(options.bookPartOpener).toBe(true);
    const v11 = await regenerate(V11, true);
    expect(v11.actions.length).toBeGreaterThan(0);
    for (const options of v11.actions) expect(options).not.toHaveProperty('bookPartOpener');
  });
});

// Lecture whiteboard plan rev 4 W3: full-slide and narration-only regeneration of a
// board explanation slide teach on the board, as the run does. Owner, 5 Dec 2026 (GTP
// run 2, O-3): the board version is `g5.v16` only.
describe('regenerateOneScene — lecture board (W3)', () => {
  const BOARD_V = { key: 'g5', version: 'g5.v16' };
  const BOARD = '## Lecture Whiteboard';
  // Owner, 7 Dec 2026: on the checked board the PLANNER decides (`[board: …]` in the plan).
  const PLANNED_BOARD = {
    contentRole: 'explanation',
    description: 'Explain patterns from the figure. [board: the worked steps]',
  };
  const boardAnswer = JSON.stringify([
    { type: 'text', content: SAUDI },
    { type: 'action', name: 'wb_draw_latex', params: { latex: 'y = 3x + 8', x: 60, y: 120 } },
    { type: 'text', content: SAUDI },
  ]);
  const explained = (): AppScene => {
    const base = preImage();
    const scene = {
      ...base,
      content: { ...base.content, contentRole: 'explanation' },
      teachingSkills: { classification: 'non-instructional' },
    } as unknown as AppScene;
    return {
      ...scene,
      alignmentBaseline: buildSceneAlignmentBaseline(scene, { origin: 'generation', now: 1 })!,
    };
  };
  async function regenerate(
    teachingModel: { key: string; version: string },
    options: { narrationOnly?: boolean; role?: string; planned?: boolean } = {},
  ) {
    const pre = explained();
    const systems: string[] = [];
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot({
        ...(options.planned === false ? {} : PLANNED_BOARD),
        contentRole: options.role ?? 'explanation',
      }),
      instruction: INSTRUCTION,
      teachingModel,
      ...(options.narrationOnly ? { narrationOnly: true } : {}),
      aiCallFor: () => async (system: string) => {
        if (!ACTIONS_PROMPT.test(system)) return content([image('src-3', 'x')]);
        systems.push(system);
        return boardAnswer;
      },
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    return { result, systems };
  }
  const types = (scene: AppScene) => (scene.actions ?? []).map((action) => action.type);
  const PHASE = ['speech', 'wb_open', 'wb_draw_latex', 'speech', 'wb_clear', 'wb_close'];

  it('a narration-only regeneration yields a phase and goes stale/material-change as today', async () => {
    const { result, systems } = await regenerate(BOARD_V, { narrationOnly: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(systems[0]).toContain(BOARD);
    expect(types(result.scene)).toEqual(PHASE);
    expect(checkLectureBoardPhase(result.scene.actions ?? [])).toEqual([]);
    expect(deriveSceneAlignment(result.scene)).toMatchObject({
      state: 'stale',
      reason: 'material-change',
    });
  });

  it('DG4-L1: a narration-only regeneration never carries the old board verdict over', async () => {
    const pre = {
      ...explained(),
      visualValidation: {
        board: { outcome: 'stripped', codes: ['WB_STEP_NOT_EQUIVALENT'], validator: 'dg4-wp1@1' },
      },
    } as AppScene;
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot(PLANNED_BOARD),
      instruction: INSTRUCTION,
      teachingModel: BOARD_V,
      narrationOnly: true,
      aiCallFor: () => async () => boardAnswer,
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scene).not.toHaveProperty('visualValidation');
  });

  it('a full-slide regeneration yields a phase too', async () => {
    const { result, systems } = await regenerate(BOARD_V);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(systems[0]).toContain(BOARD);
    expect(types(result.scene)).toEqual(PHASE);
  });

  it('the planner decides: the plan chose the board, so the writer is commanded to use it', async () => {
    const { systems } = await regenerate(BOARD_V, { narrationOnly: true });
    expect(systems[0]).toContain(
      'The lesson plan chose the whiteboard for this slide: the worked steps. You MUST work it step by step on a whiteboard while you speak.',
    );
    expect(systems[0]).not.toContain('you may work the example');
  });

  it('the planner decides: an explanation slide whose plan chose no board is taught without it', async () => {
    const plain = await regenerate(BOARD_V, { narrationOnly: true, planned: false });
    expect(plain.systems[0]).not.toContain(BOARD);
    // A board step the writer adds anyway is removed; its words stay (the g5.v16 profile).
    expect(plain.result.ok && types(plain.result.scene)).toEqual(['speech', 'speech']);
  });

  it('g5.v10–g5.v13 keep the board-free prompt; a v14 example slide loses any board step', async () => {
    for (const version of ['g5.v10', 'g5.v11', 'g5.v12', 'g5.v13']) {
      const older = await regenerate({ key: 'g5', version }, { narrationOnly: true });
      expect(older.systems[0]).not.toContain(BOARD);
    }
    const example = await regenerate(BOARD_V, { narrationOnly: true, role: 'example' });
    expect(example.systems[0]).not.toContain(BOARD);
    // The guard drops an ineligible slide's board step. On g5.v16 (the checked board, owner
    // d-14, GTP DG4-L2) its g5.v16 profile never deletes speech: the step's words stay.
    expect(example.result.ok && types(example.result.scene)).toEqual(['speech', 'speech']);
  });

  // Owner, 7 Dec 2026 (math 214, correction before removal), end to end with a stubbed
  // writer: a board with a named connector, an erase, a transform and ONE invalid drawing.
  // The invalid drawing alone leaves; the result is a plain JSON value (what the package
  // save requires) and the evidence is on the scene and handed to the caller.
  it('one invalid drawing among a transform, a connector and a delete: the rest stays, with evidence', async () => {
    const action = (name: string, params: Record<string, unknown>) => ({
      type: 'action',
      name,
      params,
    });
    const answer = JSON.stringify([
      { type: 'text', content: SAUDI },
      action('wb_draw_latex', { elementId: 'e1', latex: '2x + 6 = 20', x: 60, y: 40 }),
      action('wb_draw_text', { elementId: 'note', content: 'نطرح 6 من الطرفين', x: 520, y: 40 }),
      { type: 'text', content: SAUDI },
      action('wb_draw_latex', { elementId: 'e2', latex: '2x = 14', x: 60, y: 140 }),
      action('wb_draw_line', { from: 'e1', to: 'e2', points: ['', 'arrow'] }),
      action('wb_draw_latex', { latex: '\\text{slope} = 3', x: 60, y: 240 }),
      { type: 'text', content: SAUDI },
      action('wb_delete', { elementId: 'note' }),
      action('wb_transform', { elementId: 'e2', kind: 'equivalence', latex: 'x = 7' }),
      { type: 'text', content: SAUDI },
      action('wb_draw_latex', { elementId: 'e3', latex: 'x = 7', x: 60, y: 340 }),
      { type: 'text', content: SAUDI },
    ]);
    const pre = explained();
    const reports: LectureBoardScreenReport[] = [];
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot(PLANNED_BOARD),
      instruction: INSTRUCTION,
      teachingModel: BOARD_V,
      // The slide's own unit holds the worked equation, so the board's notation is the book's.
      sourceUnits: [
        { id: 'cu-1', text: 'حل المعادلة 2x + 6 = 20. نطرح 6 من الطرفين: 2x = 14، إذن x = 7' },
      ],
      // A governed regeneration, as every package regeneration is: the board is screened.
      governed: {
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: 'g5.v16',
          stageKey: 'lesson_introduction',
          flowIndex: 0,
          instructions: 'Explain the idea.',
        },
        resolvedSkills: [],
        teachingModel: BOARD_V,
      } as never,
      narrationOnly: true,
      aiCallFor: () => async (system: string) =>
        ACTIONS_PROMPT.test(system) ? answer : content([image('src-3', 'x')]),
      registerPolicy: policy,
      refuseFallbackActions: true,
      onBoardReport: (report) => reports.push(report),
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const actions = result.scene.actions ?? [];
    // Nothing the storage refuses (a non-finite number, `undefined`, a lone surrogate).
    expect(() => assertJsonValue(result.scene, 'scene')).not.toThrow();
    expect(JSON.parse(JSON.stringify(result.scene))).toEqual(result.scene);
    // The valid board stays, in order, as one valid g5.v16 phase; every speech stays.
    expect(types(result.scene)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_latex',
      'wb_draw_text',
      'speech',
      'wb_draw_latex',
      'wb_draw_line',
      'speech',
      'wb_delete',
      'wb_transform',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(checkLectureBoardPhase(actions, { profile: 'g5.v16' })).toEqual([]);
    expect(JSON.stringify(actions)).not.toContain('slope');
    const line = actions.find((item) => item.type === 'wb_draw_line') as unknown as {
      from: string;
      to: string;
    };
    expect([line.from, line.to]).toEqual(['wb_1', 'wb_3']);
    // The evidence: the dropped drawing, its rule and its original text, on the scene …
    const board = result.scene.visualValidation?.board;
    expect(board).toMatchObject({ outcome: 'partial', codes: ['WB_GUARD_PROJECTION'] });
    expect(board?.evidence).toEqual([
      expect.objectContaining({
        source: 'guard',
        code: 'WB_GUARD_PROJECTION',
        rule: 'latex.grammar',
        actionType: 'wb_draw_latex',
        outcome: 'removed',
        original: expect.objectContaining({ latex: '\\text{slope} = 3' }),
      }),
    ]);
    // … and handed to the caller for the diagnostics record, the same entries.
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ outcome: 'partial', codes: ['WB_GUARD_PROJECTION'] });
    expect(reports[0]!.evidence).toEqual(board?.evidence);
  });

  it('removes a board that shows a verse before the stamp and checks, keeping the speech (W4)', async () => {
    const pre = explained();
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot(PLANNED_BOARD),
      instruction: INSTRUCTION,
      teachingModel: BOARD_V,
      narrationOnly: true,
      aiCallFor: () => async (system: string) =>
        ACTIONS_PROMPT.test(system)
          ? JSON.stringify([
              { type: 'text', content: SAUDI },
              {
                type: 'action',
                name: 'wb_draw_text',
                params: { content: 'قال تعالى: وأنزلنا الحديد فيه بأس شديد', x: 60, y: 40 },
              },
              { type: 'text', content: SAUDI },
            ])
          : content([image('src-3', 'x')]),
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(types(result.scene)).toEqual(['speech', 'speech']);
  });

  it('screens a full-slide regeneration with a verse pinned on another slide (W4 review)', async () => {
    const VERSE = '﴿هُوَ الَّذِي أَنزَلَ عَلَيْكَ الْكِتَابَ مِنْهُ آيَاتٌ مُّحْكَمَاتٌ﴾';
    const pre = explained();
    const other = {
      ...preImage([{ ...image(SRC_3), id: 'v' }]),
      id: 'scene-other',
      content: {
        type: 'slide',
        canvas: {
          ...(preImage().content as { canvas: object }).canvas,
          elements: [{ id: 'v1', type: 'text', content: `<p>${VERSE}</p>`, left: 60, top: 200 }],
        },
      },
    } as unknown as AppScene;
    const pins = {
      ...snapshot(PLANNED_BOARD),
      sacredQuotes: [
        {
          kind: 'quran',
          sha256: createHash('sha256').update(VERSE, 'utf8').digest('hex'),
          sourceBlockId: '41',
          contentUnitId: 'cu-1',
          reference: 'سورة آل عمران الآية: 7',
          used: true,
        },
      ],
    } as unknown as AppDocumentOutline;
    const copied = 'هو الذي أنزل عليك الكتاب منه آيات محكمات';
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre, other],
      stage,
      outlineSnapshot: pins,
      instruction: INSTRUCTION,
      teachingModel: BOARD_V,
      aiCallFor: () => async (system: string) =>
        ACTIONS_PROMPT.test(system)
          ? JSON.stringify([
              { type: 'text', content: SAUDI },
              {
                type: 'action',
                name: 'wb_draw_text',
                params: { content: copied, x: 60, y: 40 },
              },
              { type: 'text', content: SAUDI },
            ])
          : content([image('src-3', 'x')]),
      registerPolicy: policy,
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(types(result.scene)).toEqual(['speech', 'speech']);
  });
});

// GTP fix-plan V1.1 E1 (lead ruling, 6 Dec): a model-written `until` on a g5.v16 mark is
// removed silently in the generation screen, before validation. It never refuses the
// regeneration (before E1 the field was ignored); the mark itself is kept.
describe('regenerateOneScene — a model-written until on g5.v16 (E1 strip)', () => {
  const regenerate = async () => {
    const generation = await import('@openmaic/generation');
    const withModelUntil = (async (...args: Parameters<typeof generation.generateSceneActions>) => {
      const actions = await generation.generateSceneActions(...args);
      const slide = args[1] as { elements?: Array<{ id: string }> };
      const elementId = slide.elements?.[0]?.id ?? 'missing';
      return [
        { id: 'an-model', type: 'annotate', elementId, mark: 'box', until: 'not-an-action' },
        ...actions,
      ];
    }) as typeof generation.generateSceneActions;
    const pre = preImage();
    const stub = model(content([image(SRC_3)]));
    return regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot: snapshot(),
      instruction: INSTRUCTION,
      teachingModel: { key: 'g5', version: 'g5.v16' },
      aiCallFor: stub.aiCallFor,
      registerPolicy: policy,
      refuseFallbackActions: true,
      generateActions: withModelUntil,
      now: () => 42,
    });
  };

  it('keeps the mark without its until; the regeneration is not refused', async () => {
    const result = await regenerate();
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    const mark = (result.scene.actions ?? []).find((action) => action.id === 'an-model');
    expect(mark).toMatchObject({ type: 'annotate', mark: 'box' });
    expect(mark && 'until' in mark).toBe(false);
  });
});
