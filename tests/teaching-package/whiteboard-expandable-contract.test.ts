/**
 * The contract of the two expandable-board additions (`wb_refer`, `groupId`) outside the
 * DSL: the generation gate applies the canonical rules, the contract screen removes what a
 * model wrote that the write boundary would refuse, and every site that reads a board
 * action by its `wb_` prefix already covers the new type. The storage write paths have
 * their own file (`tests/document-store/whiteboard-expandable-write-boundary.test.ts`).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ACTION_TYPES, validateAction, type Action } from '@openmaic/dsl';
import { parseActionsFromStructuredOutput } from '@openmaic/generation';

import { IMPLICIT_WB_OPEN, resolveActionTimeline } from '@/lib/choreography/timeline';
import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import {
  detectSceneAttemptBoundary,
  type BoundaryActionInput,
  type BoundaryDetectorContext,
  type BoundarySceneInput,
} from '@/lib/server/teaching-package/attempt-boundary';
import {
  BOARD_CONTRACT_SCREENED,
  screenBoardContractOf,
  screenDevelopmentVisualActions,
} from '@/lib/server/teaching-package/development-visual-actions';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import type { AppScene } from '@/lib/types/stage';
import {
  withoutLectureBoard,
  withoutLectureBoardDelivery,
} from '@/lib/whiteboard/lecture-board-delivery';

import { makeSlideScene } from '../agent-runtime/_stage-fixtures';

interface BoundaryCase {
  name: string;
  action: Record<string, unknown>;
  path?: string;
}
const cases = JSON.parse(
  readFileSync(
    join(process.cwd(), 'tests/fixtures/whiteboard-expandable/write-boundary-cases.json'),
    'utf8',
  ),
) as { rejected: Required<BoundaryCase>[]; accepted: BoundaryCase[] };

const V16 = { key: 'g5', version: 'g5.v16' };
const V11 = { key: 'g5', version: 'g5.v11' };

/** The case's action among valid ones, at index 3 of a slide scene. */
function sceneWith(action: Record<string, unknown>): AppScene {
  return {
    ...makeSlideScene('scene-1', 'stage-1', 1),
    actions: [
      { id: 'intro', type: 'speech', text: 'مقدمة' },
      { id: 'open', type: 'wb_open' },
      { id: 'first', type: 'wb_draw_text', elementId: 'wb_1', content: 'س', x: 60, y: 40 },
      action,
      { id: 'said', type: 'speech', text: 'شرح' },
    ],
  } as unknown as AppScene;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the generation gate and the submit gate apply the canonical rules', () => {
  it.each(cases.rejected)('rejects: $name', ({ action, path }) => {
    const findings = validateSceneActionStructure([sceneWith(action)]);
    expect(findings).toEqual([
      expect.objectContaining({
        code: 'ACTION_STRUCTURE_INVALID',
        sceneId: 'scene-1',
        actionId: 'case',
        path,
      }),
    ]);
  });

  it.each(cases.accepted)('accepts: $name', ({ action }) => {
    expect(validateSceneActionStructure([sceneWith(action)])).toEqual([]);
  });
});

describe('the contract screen: generation never stores what the write boundary refuses', () => {
  /**
   * A reply as a Writer could slip it: a `groupId` on a drawing with a name of its own, on
   * a transform and on a slide cue, and a reference by the name the Writer gave its
   * drawing. Parsed with every type asked for by name, as the g5.v16 board call will be.
   */
  const reply = JSON.stringify([
    { type: 'text', content: 'نبدأ.' },
    {
      type: 'action',
      name: 'wb_draw_text',
      params: { elementId: 'eq1', groupId: 'graph1', content: 'س', x: 60, y: 40 },
    },
    {
      type: 'action',
      name: 'wb_transform',
      params: { elementId: 'eq1', kind: 'geometric', dx: 0, dy: 20, groupId: 'graph1' },
    },
    { type: 'action', name: 'wb_refer', params: { elementId: 'eq1' } },
    { type: 'action', name: 'spotlight', params: { elementId: 'el_1', groupId: 'graph1' } },
    { type: 'text', content: 'ثم نشرح.' },
  ]);
  const slipped = (): Action[] => {
    const parsed = parseActionsFromStructuredOutput(reply, 'slide', [...ACTION_TYPES]);
    // A speech takes no parameter from a reply; a list built by hand can still carry one.
    return parsed.map((action, index) =>
      index === 0 ? ({ ...action, groupId: 'graph1' } as unknown as Action) : action,
    );
  };
  const typesOf = (actions: readonly unknown[]) =>
    actions.map((action) => (action as { type: string }).type);
  const warnLines = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.map((call) => call.map(String).join(' '));

  it('the slipped reply would be refused as it is', () => {
    const actions = slipped();
    expect(typesOf(actions)).toEqual([
      'speech',
      'wb_draw_text',
      'wb_transform',
      'wb_refer',
      'spotlight',
      'speech',
    ]);
    expect(actions.map((action) => validateAction(action).valid)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it('g5.v16: a malformed wb_refer is dropped, a malformed or misplaced groupId is deleted, its action kept', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const actions = slipped();
    const scene = { id: 'scene-1', actions, generationIssues: [{ code: 'KEPT', message: 'x' }] };
    const screened = screenDevelopmentVisualActions(scene, V16, { sacredQuotes: [] });

    expect(typesOf(screened.actions)).toEqual([
      'speech',
      'wb_draw_text',
      'wb_transform',
      'spotlight',
      'speech',
    ]);
    for (const action of screened.actions) {
      expect(validateAction(action).valid).toBe(true);
      expect('groupId' in action).toBe(false);
    }
    // Nothing else is touched.
    const { groupId: _groupId, ...drawing } = actions[1] as unknown as Record<string, unknown>;
    expect(screened.actions[1]).toEqual(drawing);
    expect(screened.actions[4]).toBe(actions[5]);
    expect(screened.generationIssues).toEqual([{ code: 'KEPT', message: 'x' }]);
    expect(validateSceneActionStructure([sceneWith(screened.actions[1] as never)])).toEqual([]);

    // One log line for each screened action: the code and the type, never content.
    const lines = warnLines(warn);
    expect(lines).toHaveLength(5);
    for (const [index, type] of [
      'speech',
      'wb_draw_text',
      'wb_transform',
      'wb_refer',
      'spotlight',
    ].entries()) {
      const line = lines[index]!;
      const message = line.startsWith('{') ? JSON.parse(line).message : line;
      expect(message).toMatch(new RegExp(`${BOARD_CONTRACT_SCREENED} type=${type}$`));
    }
    expect(lines.join('\n')).not.toMatch(/graph1|eq1|نبدأ|el_1/);
  });

  it('a pinned version and a call with no version keep neither addition', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const model of [V11, null]) {
      const screened = screenDevelopmentVisualActions({ actions: slipped() }, model);
      // `wb_transform` and `wb_refer` are development verbs; `groupId` goes everywhere.
      expect(typesOf(screened.actions)).toEqual(['speech', 'wb_draw_text', 'spotlight', 'speech']);
      for (const action of screened.actions) {
        expect(validateAction(action).valid).toBe(true);
        expect('groupId' in action).toBe(false);
      }
    }
  });

  it('a canonical wb_refer and a canonical groupId pass the g5.v16 screen: the SAME scene', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scene = {
      actions: [
        { id: 's0', type: 'speech', text: 'نبدأ.' },
        {
          id: 'd1',
          type: 'wb_draw_text',
          elementId: 'wb_1',
          groupId: 'wbg_1',
          content: 'س',
          x: 60,
          y: 40,
        },
        { id: 'r1', type: 'wb_refer', elementIds: ['wb_1'] },
        { id: 's1', type: 'speech', text: 'ثم نشرح.' },
      ],
    };
    expect(screenDevelopmentVisualActions(scene, V16, { sacredQuotes: [] })).toBe(scene);
    expect(screenBoardContractOf(scene)).toBe(scene);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a scene without either addition is returned as the same object, for every version', () => {
    const scene = {
      actions: [
        { id: 's0', type: 'speech', text: 'نص' },
        { id: 'p', type: 'spotlight', elementId: 'el' },
        { id: 'w', type: 'wb_draw_text', content: 'x', x: 1, y: 1 },
      ],
    };
    for (const model of [V16, V11, null]) {
      expect(screenDevelopmentVisualActions(scene, model, { sacredQuotes: [] })).toBe(scene);
    }
    expect(screenBoardContractOf({ actions: 'not a list' })).toEqual({ actions: 'not a list' });
  });

  it.each(cases.rejected)('removes what the boundary refuses: $name', ({ action }) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const screened = screenBoardContractOf(sceneWith(action));
    expect(validateSceneActionStructure([screened])).toEqual([]);
    const kept = (screened.actions ?? []).find((entry) => entry.id === 'case');
    if (action.type === 'wb_refer') {
      // A reference whose list is malformed is dropped; one that only carries a
      // misplaced groupId keeps its valid list.
      expect(kept === undefined).toBe(action.groupId === undefined);
    } else {
      const { groupId: _groupId, ...rest } = action;
      expect(kept).toEqual(rest);
    }
    expect(screened.actions).toHaveLength(kept ? 5 : 4);
  });

  it.each(cases.accepted)('keeps what the boundary accepts: $name', ({ action }) => {
    const scene = sceneWith(action);
    expect(screenBoardContractOf(scene)).toBe(scene);
  });
});

describe('a regenerated quiz: the contract screen runs before its Action gate', () => {
  const STAGE_ID = 'stage-quiz-regen';
  const SAUDI =
    'طيب يا شباب، خلونا الحين نشوف هذي الصورة مع بعض. لو ركزنا شوي بنلاحظ النمط اللي يتكرر، وهذا اللي نبي نفهمه اليوم عشان نبني عليه بعدين.';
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
  const pre = {
    id: 'scene-1',
    stageId: STAGE_ID,
    outlineId: 'o1',
    order: 1,
    title: 'تحقق',
    type: 'quiz',
    createdAt: 1,
    updatedAt: 1,
    content: {
      type: 'quiz',
      questions: [
        { id: 'q1', type: 'short_answer', question: 'ما الحد التالي؟', hasAnswer: false },
      ],
    },
    actions: [{ id: 'a1', type: 'speech', text: SAUDI }],
    sourceContentUnitIds: ['cu-1'],
  } as unknown as AppScene;
  const outlineSnapshot = {
    outlines: [
      {
        id: 'o1',
        order: 1,
        type: 'quiz',
        title: 'تحقق',
        description: 'Check the pattern.',
        keyPoints: ['patterns'],
        quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  } as unknown as AppDocumentOutline;
  const QUESTIONS = JSON.stringify([
    {
      type: 'single',
      question: 'ما الحد التالي؟ 2، 4، 6، ...',
      options: ['7', '8', '9', '10'],
      answer: ['B'],
      analysis: 'نضيف 2 كل مرة.',
    },
  ]);
  /** The narration of a model that slips a `groupId` onto an action it may write. */
  const NARRATION = JSON.stringify([
    { type: 'text', content: SAUDI },
    { type: 'action', name: 'wb_open', params: { groupId: 'graph1' } },
  ]);

  it('a stray groupId on a g5.v16 quiz action is removed, and the regeneration succeeds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await regenerateOneScene({
      scene: pre,
      scenes: [pre],
      stage,
      outlineSnapshot,
      instruction: 'بسّط السؤال',
      teachingModel: V16,
      governed: {
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: 'g5.v16',
          stageKey: 'outcome_check_understanding',
          flowIndex: 2,
          instructions: 'Check the idea.',
        },
        resolvedSkills: [],
        teachingModel: V16,
      } as never,
      aiCallFor: () => async (system: string) =>
        /^# (Slide|Quiz|Interactive|PBL).*Action Generator/m.test(system) ? NARRATION : QUESTIONS,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' }),
      refuseFallbackActions: true,
      now: () => 42,
    });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    const actions = result.scene.actions ?? [];
    expect(actions.map((action) => action.type)).toEqual(['speech', 'wb_open']);
    expect(actions.some((action) => 'groupId' in action)).toBe(false);
  });
});

describe('every site that reads a board action by its wb_ prefix covers wb_refer', () => {
  const refer = { id: 'ref', type: 'wb_refer', elementIds: ['wb_1'] };

  it('learner delivery and the export: removed with every other wb_* action', () => {
    const scene = {
      id: 'scene-1',
      actions: [
        { id: 's0', type: 'speech', text: 'نبدأ.' },
        {
          id: 'd1',
          type: 'wb_draw_text',
          elementId: 'wb_1',
          groupId: 'wbg_1',
          content: 'س',
          x: 60,
          y: 40,
        },
        refer,
        { id: 's1', type: 'speech', text: 'ثم نعود إليه.' },
      ],
    };
    expect(withoutLectureBoard(scene).actions.map((action) => action.id)).toEqual(['s0', 's1']);
    // A scene whose only board action is a reference is read without it too.
    const lone = { id: 'scene-2', actions: [scene.actions[0]!, refer, scene.actions[3]!] };
    const delivered = withoutLectureBoardDelivery({ stage: { id: 'st' }, scenes: [scene, lone] });
    expect(JSON.stringify(delivered)).not.toMatch(/wb_refer|wbg_1/);
  });

  it('the attempt boundary: a reference before the boundary is a board action, held with the board', () => {
    const ITEM = 'تحقق من فهمك\n1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
    const context: BoundaryDetectorContext = {
      units: [{ contentUnitId: 'u-check', element: 'try_it', text: ITEM }],
      expectedAnswers: { 'u-check': ['y = 2x + 3'] },
    };
    const check = (extra: BoundaryActionInput[]): BoundarySceneInput => ({
      id: 'scene-check',
      type: 'slide',
      order: 3,
      title: 'تحقق: الميل والمقطع',
      sourceContentUnitIds: ['u-check'],
      content: {
        type: 'slide',
        contentRole: 'worked_example',
        canvas: {
          elements: [
            {
              id: 'el-title',
              type: 'text',
              content: '<p><strong>تحقق: الميل والمقطع</strong></p>',
            },
            {
              id: 'el-item',
              type: 'text',
              content: '<p>1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.</p>',
            },
            { id: 'el-solution', type: 'latex', latex: 'y=2x+3' },
            { id: 'el-step', type: 'text', content: '<p>نعوّض في الصيغة</p>' },
          ],
        },
      },
      actions: [
        { id: 'sp-item', type: 'spotlight', elementId: 'el-item' },
        ...extra,
        {
          id: 's0',
          type: 'speech',
          text: 'الحين عندنا تحقق: اكتب معادلة المستقيم الذي ميله اثنين ومقطعه ثلاثة.',
        },
        { id: 's1', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل.' },
        { id: 'sp-solution', type: 'spotlight', elementId: 'el-solution' },
        {
          id: 's2',
          type: 'speech',
          text: 'نعوّض الميل والمقطع في الصيغة، فتطلع المعادلة واي يساوي اثنين إكس زائد ثلاثة.',
        },
      ],
    });
    const clean = detectSceneAttemptBoundary([check([])], 0, context);
    expect(clean.reasons).not.toContain('board_before_boundary');
    expect(clean.preReleaseActionIds).toEqual(['sp-item', 's0', 's1']);

    const withReference = detectSceneAttemptBoundary([check([refer])], 0, context);
    expect(withReference.reasons).toContain('board_before_boundary');
    expect(withReference.preReleaseActionIds).not.toContain('ref');
    expect(withReference.protectedActionIds).toContain('ref');
  });

  it('the export timeline: a reference on a closed board pays the implicit open, like any board operation', () => {
    const timeline = resolveActionTimeline([
      {
        id: 'scene-1',
        stageId: 'stage-1',
        title: 'Board',
        order: 1,
        actions: [refer, { id: 's0', type: 'speech', text: 'نبدأ.' }] as unknown as Action[],
      },
    ]);
    expect(timeline.map((segment) => segment.action.type)).toEqual([
      'wb_open',
      'wb_refer',
      'speech',
    ]);
    expect(timeline[0]!.action).toBe(IMPLICIT_WB_OPEN);
  });

  it('a mark’s `until` may not name a reference: a board action never ends a mark', () => {
    const scene = {
      actions: [
        { id: 'm1', type: 'annotate', elementId: 'text_1', mark: 'underline', until: 'ref' },
        { id: 's0', type: 'speech', text: 'نبدأ.' },
        refer,
        { id: 's1', type: 'speech', text: 'ثم نعود إليه.' },
      ],
    };
    const screened = screenDevelopmentVisualActions(scene, V16, { sacredQuotes: [] });
    expect(screened.actions[0]).toEqual({
      id: 'm1',
      type: 'annotate',
      elementId: 'text_1',
      mark: 'underline',
    });
    // The same mark may end at the speech after it.
    const legal = { actions: [{ ...scene.actions[0]!, until: 's1' }, ...scene.actions.slice(1)] };
    expect(screenDevelopmentVisualActions(legal, V16, { sacredQuotes: [] })).toBe(legal);
  });
});
