import { createHash } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import {
  checkLectureBoardPhase,
  generateSceneActions,
  type PdfImage,
  type SceneOutline,
} from '@openmaic/generation';

import type { AppStage } from '@/lib/document-store/persistence-types';
import { guideAnswerContextOf } from '@/lib/server/teaching-package/guide-answer-context';
import {
  insertOneScene,
  type InsertOneSceneInput,
} from '@/lib/server/teaching-package/insert-one-scene';
import { slidesNeedingRegeneration } from '@/lib/server/teaching-package/lifecycle';
import type { AppScene } from '@/lib/types/stage';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

/**
 * Reviewer-generated slide plan §10.3: the NEW slide is generated from the
 * normalized planned outline with no caller edit mode, only the eligible
 * images, fallback Actions refused, the narration mark on a voiced package,
 * and the minted `ins_…` outline id.
 */

const STAGE = 'stage-ios';
const stage: AppStage = { id: STAGE, name: 'Lesson', createdAt: 1, updatedAt: 1 } as AppStage;

const outline: SceneOutline = {
  id: 'ins_new',
  type: 'slide',
  order: 3,
  title: 'Friction',
  description: 'brief',
  keyPoints: ['a', 'b', 'c'],
  slideType: 'content',
  contentRole: 'explanation',
  contentKind: 'concept',
  teachingStage: { key: 'explain', flowIndex: 1 },
  sourceContentUnitIds: ['cu_3'],
  suggestedImageIds: ['src-1'],
};

const images: PdfImage[] = [
  { id: 'src-1', src: '/media/stage-ios/src-1.png', pageNumber: 1 } as PdfImage,
  { id: 'src-2', src: '/media/stage-ios/src-2.png', pageNumber: 2 } as PdfImage,
];

function run(overrides: Partial<InsertOneSceneInput> = {}) {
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
  const input: InsertOneSceneInput = {
    outline,
    newSceneId: 'scene_new',
    scenes: [
      makeSlideScene('s1', STAGE, 1),
      makeSlideScene('s2', STAGE, 2),
      makeSlideScene('s3', STAGE, 3),
    ],
    stage,
    eligibleImages: images,
    aiCallFor: () => async () => '',
    registerPolicy: null,
    generateContent: generateContent as never,
    generateActions: generateActions as never,
    now: () => 42,
    ...overrides,
  };
  return { input, generateContent, generateActions };
}

describe('insertOneScene', () => {
  it('builds the new slide under the minted ids, without any caller edit mode', async () => {
    const { input, generateContent } = run();
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scene).toMatchObject({
      id: 'scene_new',
      outlineId: 'ins_new',
      order: 3,
      type: 'slide',
      teachingStage: { key: 'explain', flowIndex: 1 },
      sourceContentUnitIds: ['cu_3'],
    });
    const options = (
      generateContent.mock.calls[0] as unknown as [unknown, unknown, Record<string, unknown>]
    )[2];
    expect(options).not.toHaveProperty('editDirective');
    expect(options).not.toHaveProperty('baselineContent');
    // Only the eligible images the plan selected.
    expect((options.assignedImages as PdfImage[]).map((image) => image.id)).toEqual(['src-1']);
  });

  it('a g5.v8 package generates the inserted slide under the visible-working rule', async () => {
    const optionsFor = async (teachingModel?: { key: string; version: string }) => {
      const { input, generateContent } = run(teachingModel ? { teachingModel } : {});
      await insertOneScene(input);
      return (
        generateContent.mock.calls[0] as unknown as [unknown, unknown, Record<string, unknown>]
      )[2];
    };
    expect(await optionsFor({ key: 'g5', version: 'g5.v8' })).toMatchObject({
      visibleWorkingSteps: true,
    });
    expect(await optionsFor({ key: 'g5', version: 'g5.v7' })).not.toHaveProperty(
      'visibleWorkingSteps',
    );
    expect(await optionsFor()).not.toHaveProperty('visibleWorkingSteps');
  });

  it('g5.v12 (W2.5, review LOW-1): the inserted slide’s canvas and narration get bookPartOpener; v11 never', async () => {
    const callsFor = async (teachingModel: { key: string; version: string }) => {
      const { input, generateContent, generateActions } = run({ teachingModel });
      await insertOneScene(input);
      const at = (spy: { mock: { calls: unknown[][] } }, index: number) =>
        spy.mock.calls.map((call) => call[index] as Record<string, unknown>);
      return { content: at(generateContent, 2), actions: at(generateActions, 3) };
    };
    const v12 = await callsFor({ key: 'g5', version: 'g5.v12' });
    expect(v12.content.length).toBeGreaterThan(0);
    expect(v12.actions.length).toBeGreaterThan(0);
    for (const options of [...v12.content, ...v12.actions]) {
      expect(options.bookPartOpener).toBe(true);
    }
    const v11 = await callsFor({ key: 'g5', version: 'g5.v11' });
    expect(v11.content.length).toBeGreaterThan(0);
    expect(v11.actions.length).toBeGreaterThan(0);
    for (const options of [...v11.content, ...v11.actions]) {
      expect(options).not.toHaveProperty('bookPartOpener');
    }
  });

  it('places a sentinel for the new slide in the Actions page context', async () => {
    const { input, generateActions } = run();
    await insertOneScene(input);
    const ctx = (
      generateActions.mock.calls[0] as unknown as [
        unknown,
        unknown,
        unknown,
        { ctx: Record<string, unknown> },
      ]
    )[3].ctx;
    expect(ctx).toMatchObject({ pageIndex: 3, totalPages: 4 });
  });

  it('refuses model-free fallback Actions', async () => {
    const generateActions = vi.fn(
      async (
        _o: unknown,
        _c: unknown,
        _a: unknown,
        options: { onFallback: (info: { code: string }) => void },
      ) => {
        options.onFallback({ code: 'invalid-json' });
        return [];
      },
    );
    const { input } = run({ generateActions: generateActions as never });
    const result = await insertOneScene(input);
    expect(result).toMatchObject({ ok: false, code: 'SCENE_ACTION_GENERATION_FAILED' });
  });

  it('a voiced package marks the new slide for the existing audio repair (D-11)', async () => {
    const voiced = {
      ...makeSlideScene('s1', STAGE, 1),
      actions: [{ id: 'sp', type: 'speech', text: 'hello', audioId: 'aud-1' }],
    } as unknown as AppScene;
    const { input } = run({ scenes: [voiced, makeSlideScene('s2', STAGE, 2)] });
    const result = await insertOneScene(input);
    expect(result.ok && result.scene.generationIssues?.[0]?.code).toBe('NARRATION_AUDIO_FAILED');
    const silent = await insertOneScene(run().input);
    expect(silent.ok && silent.scene.generationIssues).toBeFalsy();
  });

  it('an empty content answer fails without assembling a slide', async () => {
    const { input } = run({ generateContent: vi.fn(async () => null) as never });
    expect(await insertOneScene(input)).toMatchObject({
      ok: false,
      code: 'SCENE_CONTENT_GENERATION_FAILED',
    });
  });
});

// H-2 (owner rule, 4 Nov 2026): no verse or hadith item on an inserted exercise slide.
describe('insertOneScene — exercise slide without verse items', () => {
  const VERSE = '﴿هُوَ الَّذِي أَنزَلَ عَلَيْكَ الْكِتَابَ مِنْهُ آيَاتٌ مُّحْكَمَاتٌ﴾';
  const pins = [
    {
      kind: 'quran' as const,
      sha256: createHash('sha256').update(VERSE, 'utf8').digest('hex'),
      sourceBlockId: '41',
      contentUnitId: 'cu_3',
      reference: 'سورة آل عمران الآية: 7',
      used: true,
    },
  ];
  const textElement = (content: string) => ({
    id: 'text-1',
    type: 'text',
    content,
    left: 10,
    top: 10,
    width: 300,
    height: 50,
    rotate: 0,
    defaultFontName: 'Tajawal',
    defaultColor: '#111111',
  });
  const insert = (teachingModel: { key: string; version: string }) =>
    insertOneScene(
      run({
        teachingModel,
        sacred: {
          pins,
          sourceTexts: [`1) بيت الشعر الأول\n2) ${VERSE}`],
          exerciseUnitIds: ['cu_3'],
        },
        generateContent: vi.fn(async () => ({
          elements: [textElement(`<p>1) بيت الشعر الأول</p><p>2) ${VERSE}</p>`)],
        })) as never,
        generateActions: vi.fn(async () => [
          { id: 'a1', type: 'speech', text: `قال تعالى: ${VERSE}` },
          { id: 'a2', type: 'speech', text: 'نحل البيت الأول معًا.' },
        ]) as never,
      }).input,
    );

  it('drops the verse item, shown and spoken, and never leaves an empty speech', async () => {
    const result = await insert({ key: 'g5', version: 'g5.v8' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const shown = JSON.stringify(
      result.scene.content.type === 'slide' ? result.scene.content.canvas.elements : [],
    );
    expect(shown).toContain('بيت الشعر الأول');
    expect(shown).not.toMatch(/[﴾﴿]/);
    const speeches = (result.scene.actions ?? []).filter((action) => action.type === 'speech');
    expect(speeches.map((action) => (action as { text: string }).text)).toEqual([
      'نحل البيت الأول معًا.',
    ]);
  });

  it('keeps the verse before g5.v8', async () => {
    const result = await insert({ key: 'g5', version: 'g5.v7' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(JSON.stringify(result.scene.content)).toMatch(/﴿/);
  });
});

// g5.v11 (re-review finding 5c): an inserted try-it slide still stating a checked answer
// after its check is kept and marked like the run's, naming the item, never the answer.
describe('insertOneScene — g5.v11 try-it slide still stating the answer', () => {
  const guideAnswers = guideAnswerContextOf({
    teachingModel: { key: 'g5', version: 'g5.v11' },
    snapshot: {
      bookStructure: {
        templateVersionId: '3',
        rules: [],
        units: [
          {
            contentUnitId: '6234',
            kind: 'UNDERSTANDING_CHECK',
            element: 'try_it',
            required: true,
            partIndex: 1,
          },
        ],
      },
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
  const tryOutline: SceneOutline = {
    ...outline,
    title: 'جرّب',
    contentRole: 'check_understanding',
    sourceContentUnitIds: ['6234'],
  };
  const line = (text: string) => ({
    elements: [
      {
        id: 'text-1',
        type: 'text',
        content: `<p>${text}</p>`,
        left: 10,
        top: 10,
        width: 300,
        height: 50,
        rotate: 0,
        defaultFontName: 'Tajawal',
        defaultColor: '#111111',
      },
    ],
  });
  const insertTry = (canvas: string, speech: string, withGuide = true) => {
    const generateContent = vi.fn(async () => line(canvas));
    const generateActions = vi.fn(async () => [{ id: 'a1', type: 'speech', text: speech }]);
    const { input } = run({
      outline: tryOutline,
      ...(withGuide ? { guideAnswers } : {}),
      generateContent: generateContent as never,
      generateActions: generateActions as never,
    });
    return { result: insertOneScene(input), generateContent, generateActions };
  };
  const leakIssues = (scene: AppScene) =>
    (scene.generationIssues ?? []).filter((issue) => issue.code === 'GUIDE_ANSWER_LEAK');

  it('a canvas still stating it after its check is kept with a GUIDE_ANSWER_LEAK issue', async () => {
    const { result, generateContent } = insertTry('الحد التالي هو 12', 'جرّب بنفسك.');
    const inserted = await result;
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    // First, then once with the check's correction (naming no value).
    expect(generateContent).toHaveBeenCalledTimes(2);
    const correction = (
      generateContent.mock.calls[1] as unknown as [unknown, unknown, { correctiveNote?: string }]
    )[2].correctiveNote;
    expect(correction).toContain('1A');
    expect(correction).not.toMatch(/12|١٢/);
    const issues = leakIssues(inserted.scene);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.message).toContain('item 1A');
    expect(issues[0]!.message).not.toMatch(/12|١٢/);
  });

  it('a narration still stating it after its retry marks the slide too', async () => {
    const { result, generateActions } = insertTry('ما الحد التالي؟', 'الحد التالي هو 12');
    const inserted = await result;
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    expect(generateActions).toHaveBeenCalledTimes(2);
    expect(leakIssues(inserted.scene).map((issue) => issue.message)).toEqual([
      expect.stringContaining('item 1A'),
    ]);
  });

  // GTP fix-plan V1.1 F4-review m2 (g5.v16): the guide-leak re-narration settles its activity
  // gate WITHOUT a second re-ask: what fails resolves at once (here: the leaking activity
  // leaves, the speech stays). Before: a third narration call.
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
        ? [{ id: 'a1', type: 'speech', text: 'الحد التالي هو 12' }]
        : [{ id: 'a1', type: 'speech', text: 'جرّب بنفسك.' }, structuredClone(leakingActivity)],
    );
    const { input } = run({
      outline: tryOutline,
      guideAnswers,
      teachingModel: { key: 'g5', version: 'g5.v16' },
      generateContent: vi.fn(async () => line('ما الحد التالي؟')) as never,
      generateActions: generateActions as never,
    });
    const inserted = await insertOneScene(input);
    expect(inserted.ok).toBe(true);
    if (!inserted.ok) return;
    // The first narration, then the guide-leak re-ask; never a gate re-ask on top.
    expect(generateActions).toHaveBeenCalledTimes(2);
    expect((inserted.scene.actions ?? []).map((action) => action.type)).toEqual(['speech']);
  });

  it('a try-it slide that states no answer, and an insert without the guide, are unmarked', async () => {
    const clean = await insertTry('ما الحد التالي؟', 'جرّب بنفسك.').result;
    expect(clean.ok && clean.scene.generationIssues).toBeFalsy();
    // g5.v10 (no pinned guide): one content call, nothing checked, nothing marked.
    const plain = insertTry('الحد التالي هو 12', 'الحد التالي هو 12', false);
    const inserted = await plain.result;
    expect(plain.generateContent).toHaveBeenCalledTimes(1);
    expect(inserted.ok && inserted.scene.generationIssues).toBeFalsy();
  });
});

// Lecture whiteboard plan rev 4 W3: an inserted board slide teaches on the board. Owner,
// 5 Dec 2026 (GTP run 2, O-3): the board version is `g5.v16` only.
describe('insertOneScene — lecture board (W3)', () => {
  const BOARD_V = { key: 'g5', version: 'g5.v16' };
  const math = { ...stage, subjectCode: 'MATH' } as AppStage;
  // Owner, 7 Dec 2026: on the checked board the PLANNER decides (`[board: …]` in the plan).
  const PLANNED_BOARD: SceneOutline = {
    ...outline,
    description: `${outline.description} [board: the worked steps]`,
  };
  const boardOptionOf = async (teachingModel: { key: string; version: string }, on = math) => {
    const { input, generateActions } = run({ teachingModel, stage: on });
    await insertOneScene(input);
    return (generateActions.mock.calls[0] as unknown as [0, 0, 0, Record<string, unknown>])[3]
      .boardTeaching;
  };

  it('DG4-L2: the checked board also passes the g5.v16 guard profile; g5.v15 does not', async () => {
    const optionsOf = async (teachingModel: { key: string; version: string }) => {
      const { input, generateActions } = run({ teachingModel, stage: math });
      await insertOneScene(input);
      return (generateActions.mock.calls[0] as unknown as [0, 0, 0, Record<string, unknown>])[3];
    };
    const v16 = await optionsOf(BOARD_V);
    expect(v16.boardV16).toBe(true);
    expect(typeof v16.onBoardFindings).toBe('function');
    expect(await optionsOf({ key: 'g5', version: 'g5.v15' })).not.toHaveProperty('boardV16');
  });

  it('passes boardTeaching for g5.v16 MATH, PHYSICS, CHEMISTRY and BIOLOGY only (d-13)', async () => {
    expect(await boardOptionOf(BOARD_V)).toBe(true);
    for (const subjectCode of ['PHYSICS', 'CHEMISTRY', 'BIOLOGY']) {
      expect(await boardOptionOf(BOARD_V, { ...stage, subjectCode } as AppStage)).toBe(true);
    }
    for (const version of ['g5.v10', 'g5.v11', 'g5.v12', 'g5.v13', 'g5.v14', 'g5.v15']) {
      expect(await boardOptionOf({ key: 'g5', version })).toBeUndefined();
    }
    expect(await boardOptionOf(BOARD_V, stage)).toBeUndefined();
    expect(
      await boardOptionOf({ key: 'g5', version: 'g5.v15' }, {
        ...stage,
        subjectCode: 'BIOLOGY',
      } as AppStage),
    ).toBeUndefined();
    expect(
      await boardOptionOf(BOARD_V, { ...stage, subjectCode: 'ARABIC' } as AppStage),
    ).toBeUndefined();
  });

  it('removes an inserted board that shows a verse, keeping its speech (W4)', async () => {
    const answer = JSON.stringify([
      { type: 'text', content: 'Iron is a strong metal.' },
      {
        type: 'action',
        name: 'wb_draw_text',
        params: { content: 'قال تعالى: وأنزلنا الحديد فيه بأس شديد', x: 60, y: 40 },
      },
      { type: 'text', content: 'Iron is used to build bridges.' },
    ]);
    const { input } = run({
      outline: PLANNED_BOARD,
      teachingModel: BOARD_V,
      stage: { ...stage, subjectCode: 'CHEMISTRY' } as AppStage,
      generateActions: generateSceneActions,
      aiCallFor: () => async () => answer,
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.scene.actions ?? []).map((action) => action.type)).toEqual(['speech', 'speech']);
  });

  it('yields one phase through the real generator and marks it for the audio repair', async () => {
    const prompts: string[] = [];
    const answer = JSON.stringify([
      { type: 'text', content: 'Friction slows things.' },
      { type: 'action', name: 'wb_draw_latex', params: { latex: 'F = ma', x: 60, y: 120 } },
      { type: 'text', content: 'Force equals mass times acceleration.' },
    ]);
    const voiced = {
      ...makeSlideScene('s1', STAGE, 1),
      actions: [{ id: 'sp', type: 'speech', text: 'hello', audioId: 'aud-1' }],
    } as unknown as AppScene;
    const { input } = run({
      outline: PLANNED_BOARD,
      teachingModel: BOARD_V,
      stage: math,
      scenes: [voiced],
      generateActions: generateSceneActions,
      aiCallFor: () => async (system: string) => {
        prompts.push(system);
        return answer;
      },
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(prompts.some((system) => system.includes('## Lecture Whiteboard'))).toBe(true);
    // The plan chose the board, so the writer is commanded to use it, never offered.
    expect(
      prompts.some((system) =>
        system.includes(
          'The lesson plan chose the whiteboard for this slide: the worked steps. You MUST work it step by step on a whiteboard while you speak.',
        ),
      ),
    ).toBe(true);
    const actions = result.scene.actions ?? [];
    expect(checkLectureBoardPhase(actions)).toEqual([]);
    expect(actions.map((action) => action.type)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(result.scene.generationIssues?.[0]?.code).toBe('NARRATION_AUDIO_FAILED');
  });

  it('the planner decides: an inserted slide whose plan chose no board is taught without it', async () => {
    const prompts: string[] = [];
    const answer = JSON.stringify([
      { type: 'text', content: 'Friction slows things.' },
      { type: 'action', name: 'wb_draw_latex', params: { latex: 'F = ma', x: 60, y: 120 } },
      { type: 'text', content: 'Force equals mass times acceleration.' },
    ]);
    const { input } = run({
      teachingModel: BOARD_V,
      stage: math,
      generateActions: generateSceneActions,
      aiCallFor: () => async (system: string) => {
        prompts.push(system);
        return answer;
      },
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(prompts.some((system) => system.includes('## Lecture Whiteboard'))).toBe(false);
    expect((result.scene.actions ?? []).map((action) => action.type)).toEqual(['speech', 'speech']);
  });
});

// GTP DG5 T1 (H-1): the inserted slide's narration passes the activity gate on g5.v16 only.
describe('insertOneScene — DG5 T1 activity gate', () => {
  const leaking = {
    id: 'act',
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'الجواب 5 ، اكتبه',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '5' },
  };
  const actionsWith = () =>
    vi.fn(async () => [{ id: 'a1', type: 'speech', text: 'Friction slows things.' }, leaking]);

  it('g5.v16: re-asks once with a codes-only note, then strips the activity and keeps the speech', async () => {
    const generateActions = actionsWith();
    const { input } = run({
      teachingModel: { key: 'g5', version: 'g5.v16' },
      generateActions: generateActions as never,
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(generateActions).toHaveBeenCalledTimes(2);
    const second = (
      generateActions.mock.calls[1] as unknown as [
        unknown,
        unknown,
        unknown,
        Record<string, unknown>,
      ]
    )[3];
    expect(String(second.correctiveContext)).toContain('ACTIVITY_ANSWER_LEAK');
    expect(String(second.correctiveContext)).not.toContain('الجواب');
    expect((result.scene.actions ?? []).map((action) => action.type)).toEqual(['speech']);
  });

  // GTP fix-plan V1.1 C1-refusal (lead ruling 4): a required activity kept unscored on an
  // inserted slide carries the blocking ACTIVITY_AUTHORITY_MISSING issue.
  it('g5.v16: a required activity still unscored after the re-ask marks the inserted slide', async () => {
    const required = {
      id: 'req',
      type: 'activity',
      pattern: 'independent_application',
      prompt: 'طبّق ما تعلمته على مثال جديد.',
      inputType: 'free_text',
      evaluation: 'ack',
    };
    const generateActions = vi.fn(async () => [
      { id: 'a1', type: 'speech', text: 'Friction slows things.' },
      required,
    ]);
    const { input } = run({
      teachingModel: { key: 'g5', version: 'g5.v16' },
      generateActions: generateActions as never,
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(generateActions).toHaveBeenCalledTimes(2);
    expect((result.scene.generationIssues ?? []).map((issue) => issue.code)).toContain(
      'ACTIVITY_AUTHORITY_MISSING',
    );
  });

  // GTP fix-plan V1.1 F4-review M1: an inserted slide whose only removal is a recheck that
  // could never play carries the advisory ACTIVITY_RECHECK_DROPPED (no re-ask, no block).
  it('F4-review M1: a recheck-only removal marks the inserted slide with the advisory note only', async () => {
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
    const generateActions = vi.fn(async () => [
      { id: 'a1', type: 'speech', text: 'Friction slows things.' },
      recheck,
    ]);
    const { input } = run({
      teachingModel: { key: 'g5', version: 'g5.v16' },
      generateActions: generateActions as never,
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(generateActions).toHaveBeenCalledTimes(1);
    expect((result.scene.actions ?? []).map((action) => action.type)).toEqual(['speech']);
    expect((result.scene.generationIssues ?? []).map((issue) => issue.code)).toEqual([
      'ACTIVITY_RECHECK_DROPPED',
    ]);
    expect(slidesNeedingRegeneration([result.scene])).toEqual([]);
  });

  // GTP fix-plan V1.1 F4-review m3: the insertion path records its gate codes, as the run
  // and a regeneration do (before: only the blocking authority issue left the gate).
  it('F4-review m3: the gate codes of both narrations reach onNarrationIssues', async () => {
    const recorded: string[][] = [];
    const generateActions = actionsWith();
    const { input } = run({
      teachingModel: { key: 'g5', version: 'g5.v16' },
      generateActions: generateActions as never,
      onNarrationIssues: (codes) => void recorded.push([...codes]),
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    expect(generateActions).toHaveBeenCalledTimes(2);
    expect(recorded.filter((codes) => codes.includes('ACTIVITY_ANSWER_LEAK'))).toHaveLength(2);
  });

  // GTP fix-plan V1.1 F4-review m1: what the gate drops or labels in place on a clean
  // narration (no finding, so no settle used to run) is recorded; the tag stays dropped.
  it('F4-review m1: a dropped tag and an authored-ack practice label are recorded (no re-ask)', async () => {
    const recorded: string[] = [];
    const generateActions = vi.fn(async () => [
      { id: 'a1', type: 'speech', text: 'Friction slows things.' },
      {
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
      },
      {
        id: 'ak',
        type: 'activity',
        pattern: 'understanding_check',
        prompt: 'ما الذي يحدث للماء عند تسخينه؟',
        inputType: 'free_text',
        evaluation: 'ack',
      },
    ]);
    const { input } = run({
      teachingModel: { key: 'g5', version: 'g5.v16' },
      generateActions: generateActions as never,
      onNarrationIssues: (codes) => void recorded.push(...codes),
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(generateActions).toHaveBeenCalledTimes(1);
    expect(recorded).toEqual(['ACTIVITY_OPTION_TAG_DROPPED', 'ACTIVITY_UNGRADED_PRACTICE']);
    expect(JSON.stringify(result.scene.actions)).not.toContain('guess');
  });

  it('g5.v15: no gate, one narration call (the version screen drops the activity as before)', async () => {
    const generateActions = actionsWith();
    const { input } = run({
      teachingModel: { key: 'g5', version: 'g5.v15' },
      generateActions: generateActions as never,
    });
    const result = await insertOneScene(input);
    expect(result.ok).toBe(true);
    expect(generateActions).toHaveBeenCalledTimes(1);
    const first = (
      generateActions.mock.calls[0] as unknown as [
        unknown,
        unknown,
        unknown,
        Record<string, unknown>,
      ]
    )[3];
    expect(first).not.toHaveProperty('correctiveContext');
  });
});

// GTP fix-plan V1.1 E3 (WB12, g5.v16 only): a model-authored mid-sentence cue is placed by
// splitting the narration before TTS; each part is its own clip, so the mark starts at a real
// clip boundary. Pinned versions keep today's strip.
describe('insertOneScene — E3 authored cues through the real generator', () => {
  const answer = JSON.stringify([
    { type: 'text', content: 'Look at the slide.' },
    {
      type: 'action',
      name: 'annotate',
      params: { elementId: 'text-1', mark: 'underline', anchor: { text: 'slows things' } },
    },
    { type: 'text', content: 'Friction slows things down.' },
  ]);
  const insertWith = async (version: string) => {
    const teachingModel = { key: 'g5', version };
    const { input } = run({
      teachingModel,
      // A governed g5.v16 insertion carries its Flow position (the generator keeps the
      // development verbs for that version).
      governed: {
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: version,
          stageKey: 'explain',
          flowIndex: 1,
          instructions: 'Explain.',
        },
        resolvedSkills: [],
        teachingModel,
      },
      generateActions: generateSceneActions,
      aiCallFor: () => async () => answer,
    });
    return insertOneScene(input);
  };

  it('g5.v16: the following sentence is split at the quoted words; the saved scene has no anchor', async () => {
    const result = await insertWith('g5.v16');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const actions = result.scene.actions ?? [];
    expect(actions.map((action) => action.type)).toEqual([
      'speech',
      'speech',
      'annotate',
      'speech',
    ]);
    expect(
      actions.filter((action) => action.type === 'speech').map((action) => action.text),
    ).toEqual(['Look at the slide.', 'Friction ', 'slows things down.']);
    expect(actions.some((action) => 'anchor' in action)).toBe(false);
  });

  it('g5.v15: no split, the mark is not kept (pinned behaviour)', async () => {
    const result = await insertWith('g5.v15');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((result.scene.actions ?? []).map((action) => action.type)).toEqual(['speech', 'speech']);
  });
});
