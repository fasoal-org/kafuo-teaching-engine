import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: logs.info, warn: logs.warn, error: vi.fn(), debug: vi.fn() }),
}));
const logs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));

import { detectAttemptBoundaries } from '@/lib/server/teaching-package/attempt-boundary';
import {
  ATTEMPT_RELEASE_CAPABILITY,
  declaresAttemptRelease,
  heldActivitiesOf,
  protectedMediaPaths,
  releaseEventsFor,
  releasedActivityIds,
  withholdScene,
  withholdStageScenes,
} from '@/lib/server/teaching-package/attempt-release';
import { applyLearnerAttemptHold } from '@/lib/server/teaching-package/learner-attempt-hold';
import {
  clearProtectedMediaCache,
  isProtectedMediaPath,
  protectedMediaOfStage,
} from '@/lib/server/teaching-package/protected-media';
import { renderSceneText } from '@/lib/server/teaching-package/question-generation';
import type { AppScene } from '@/lib/types/stage';

/**
 * GTP DG1-WP3 T6/T8: learner withholding of held activities, the release-event rules
 * (DEC-04 a), the capability and legacy rules (DEC-04 i, condition 2), the media set (D6)
 * and the Help grounding view (D7). Security cases S-1, S-7, S-8, S-9, S-12 are named
 * where covered here; the backend cases are in `zakrly-backend`
 * `tests/unit/modules/student_progress/test_activity_releases.py`.
 */

const STAGE = 'stage-hold';
const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
const SOLUTION_TEXT = 'نعوّض الميل والمقطع، فتطلع المعادلة واي يساوي اثنين إكس زائد ثلاثة.';
const audio = (id: string) => `/api/classroom-media/${STAGE}/media/tts-${id}-abc.mp3`;

function checkScene(): AppScene {
  return {
    id: 'scene-check',
    stageId: STAGE,
    type: 'slide',
    order: 2,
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
            content: '<p>تحقق: الميل والمقطع</p>',
            left: 0,
            top: 0,
            width: 10,
            height: 10,
          },
          {
            id: 'el-item',
            type: 'text',
            content: `<p>${ITEM}</p>`,
            left: 0,
            top: 20,
            width: 10,
            height: 10,
          },
          {
            id: 'el-solution',
            type: 'latex',
            latex: 'y=2x+3',
            left: 5,
            top: 40,
            width: 30,
            height: 12,
          },
          {
            id: 'el-graph',
            type: 'image',
            src: `/api/classroom-media/${STAGE}/media/graph.png`,
            left: 50,
            top: 40,
            width: 40,
            height: 30,
          },
        ],
      },
    },
    actions: [
      { id: 'sp-item', type: 'spotlight', elementId: 'el-item' },
      {
        id: 's-read',
        type: 'speech',
        text: 'السؤال: اكتب معادلة المستقيم الذي ميله اثنين ومقطعه ثلاثة.',
        audioUrl: audio('s-read'),
      },
      {
        id: 's-cue',
        type: 'speech',
        text: 'وقف الفيديو الحين وجرّب تحل بنفسك.',
        audioUrl: audio('s-cue'),
      },
      { id: 'sp-sol', type: 'spotlight', elementId: 'el-solution' },
      { id: 's-sol', type: 'speech', text: SOLUTION_TEXT, audioUrl: audio('s-sol') },
      { id: 'sp-graph', type: 'spotlight', elementId: 'el-graph' },
    ],
  } as unknown as AppScene;
}

const explainScene = {
  id: 'scene-explain',
  stageId: STAGE,
  type: 'slide',
  order: 1,
  title: 'الشرح',
  sourceContentUnitIds: ['u-key'],
  content: { type: 'slide', contentRole: 'explanation', canvas: { elements: [] } },
  actions: [{ id: 'e1', type: 'speech', text: 'شرح.' }],
} as unknown as AppScene;

const attemptQuiz = {
  id: 'scene-attempt',
  stageId: STAGE,
  type: 'quiz',
  order: 3,
  outlineId: 'sol-attempt',
  sourceContentUnitIds: ['u-ex'],
  content: { type: 'quiz', questions: [{ id: 'q1', question: 'اكتب المعادلة.' }] },
  actions: [],
} as unknown as AppScene;

const solutionScene = {
  id: 'scene-sol',
  stageId: STAGE,
  type: 'slide',
  order: 4,
  outlineId: 'sol',
  title: 'حل التمرين ٤',
  sourceContentUnitIds: ['u-ex'],
  content: { type: 'slide', contentRole: 'worked_example', canvas: { elements: [] } },
  actions: [{ id: 'x1', type: 'speech', text: 'الحل: واي يساوي خمسة.', audioUrl: audio('x1') }],
} as unknown as AppScene;

const SCENES = [explainScene, checkScene(), attemptQuiz, solutionScene];
const CONTEXT = {
  detector: {
    units: [
      { contentUnitId: 'u-key', element: 'key_concept', text: 'مفهوم' },
      { contentUnitId: 'u-check', element: 'try_it', text: ITEM },
      { contentUnitId: 'u-ex', element: 'exercise', text: '4) اكتب المعادلة.' },
    ],
  },
  subjectCode: 'MATH',
  unitTexts: new Map([
    ['u-check', ITEM],
    ['u-ex', '4) اكتب المعادلة.'],
  ]),
};

function held() {
  return heldActivitiesOf(detectAttemptBoundaries(SCENES as never, CONTEXT.detector));
}

beforeEach(() => {
  logs.info.mockClear();
  logs.warn.mockClear();
  clearProtectedMediaCache();
});

describe('held activities and release events (DEC-04 a)', () => {
  it('finds the one-slide check and the exercise solution, never the explanation or quiz', () => {
    expect(held().map((a) => [a.sceneId, a.activityClass, a.attemptQuizSceneId])).toEqual([
      ['scene-check', 'one_slide_check', undefined],
      ['scene-sol', 'exercise_solution', 'scene-attempt'],
    ]);
  });

  it('show_solution opens only MATH checks / pause-and-try; verified_attempt only exercises', () => {
    expect(releaseEventsFor('one_slide_check', 'MATH')).toEqual(['show_solution']);
    expect(releaseEventsFor('slide_try', 'math')).toEqual(['show_solution']);
    expect(releaseEventsFor('one_slide_check', 'CHEMISTRY')).toEqual([]);
    expect(releaseEventsFor('exercise_solution', 'CHEMISTRY')).toEqual(['verified_attempt']);
  });

  it('S-1: a release with the wrong event, the wrong scene or an unknown activity is ignored', () => {
    const activities = held();
    const released = releasedActivityIds(
      activities,
      [
        {
          sceneId: 'scene-sol',
          activityId: 'exercise_solution:scene-sol',
          reason: 'show_solution',
        },
        {
          sceneId: 'scene-other',
          activityId: 'one_slide_check:scene-check',
          reason: 'show_solution',
        },
        { sceneId: 'scene-x', activityId: 'one_slide_check:scene-x', reason: 'show_solution' },
      ],
      'MATH',
    );
    expect([...released]).toEqual([]);
    expect([
      ...releasedActivityIds(
        activities,
        [
          {
            sceneId: 'scene-check',
            activityId: 'one_slide_check:scene-check',
            reason: 'show_solution',
          },
        ],
        'CHEMISTRY',
      ),
    ]).toEqual([]);
  });
});

describe('withholdScene (D3, D5)', () => {
  it('S-9/S-7/S-8: a clean check keeps the item reading and cue only; protected parts become placeholders', () => {
    const [check] = held();
    const scene = withholdScene(checkScene(), check!, {
      itemsCard: ITEM,
      releaseEvents: ['show_solution'],
    });
    const actions = scene.actions as Array<{ id: string; audioUrl?: string }>;
    // S-9: nothing beyond the boundary exists to seek, replay or deep-link to.
    expect(actions.map((a) => a.id)).toEqual(['sp-item', 's-read', 's-cue']);
    // S-7: no audio link of the solution speech is delivered.
    expect(JSON.stringify(scene)).not.toContain(audio('s-sol'));
    // S-8: the protected latex and image keep their box but lose text and src.
    const elements = (
      scene.content as unknown as { canvas: { elements: Array<Record<string, unknown>> } }
    ).canvas.elements;
    const solution = elements.find((e) => e.id === 'el-solution')!;
    expect(solution).toMatchObject({
      type: 'text',
      content: '',
      left: 5,
      top: 40,
      width: 30,
      attemptProtected: true,
    });
    expect(solution).not.toHaveProperty('latex');
    expect(elements.find((e) => e.id === 'el-graph')).not.toHaveProperty('src');
    expect(elements.find((e) => e.id === 'el-item')!.content).toContain('اكتب معادلة');
    expect((scene as unknown as { attemptBoundary: unknown }).attemptBoundary).toMatchObject({
      state: 'held',
      activityId: 'one_slide_check:scene-check',
      itemsCard: ITEM,
      releaseEvents: ['show_solution'],
      capability: ATTEMPT_RELEASE_CAPABILITY,
    });
  });

  it('S-12: the Help text of a held scene carries no solution', () => {
    const [check] = held();
    const scene = withholdScene(checkScene(), check!, { itemsCard: null, releaseEvents: [] });
    const text = renderSceneText(scene as AppScene, { quizAnalysis: false });
    expect(text).not.toContain(SOLUTION_TEXT);
    expect(text).not.toContain('y=2x+3');
    expect(renderSceneText(checkScene(), { quizAnalysis: false })).toContain(SOLUTION_TEXT);
  });

  it('R-264: a held scene never carries the slide assistance (its explanation is the solution)', () => {
    const [check] = held();
    const stored = checkScene();
    const withAssistance = {
      ...stored,
      content: {
        ...(stored.content as unknown as Record<string, unknown>),
        assistance: { hint: 'h', explanation: SOLUTION_TEXT },
      },
    } as unknown as AppScene;
    const scene = withholdScene(withAssistance, check!, { itemsCard: null, releaseEvents: [] });
    expect(JSON.stringify(scene)).not.toContain(SOLUTION_TEXT);
    expect((scene.content as unknown as Record<string, unknown>).assistance).toBeUndefined();
    // The stored scene is untouched.
    expect(
      (
        (withAssistance.content as unknown as Record<string, unknown>).assistance as {
          explanation: string;
        }
      ).explanation,
    ).toBe(SOLUTION_TEXT);
  });

  it('D6: the protected media are exactly the withheld files', () => {
    const [check] = held();
    expect([...protectedMediaPaths(checkScene(), check!)].sort()).toEqual([
      `${STAGE}/media/graph.png`,
      `${STAGE}/media/tts-s-sol-abc.mp3`,
    ]);
  });

  it('a released activity is delivered whole', () => {
    const out = withholdStageScenes(SCENES, held(), {
      released: new Set(['exercise_solution:scene-sol']),
      subjectCode: 'MATH',
      unitTexts: CONTEXT.unitTexts,
    });
    expect(out.heldSceneIds).toEqual(['scene-check']);
    expect(out.scenes[3]).toBe(solutionScene);
  });
});

describe('applyLearnerAttemptHold (capability, releases, legacy)', () => {
  const scope = {
    tenantId: '1',
    studentRef: 'ref-1',
    learningItemId: '55',
    learningItemType: 'lesson',
  };
  const base = { stageId: STAGE, versionId: 'tpv-1', tenantId: '1' };
  const document = { stage: { id: STAGE }, scenes: SCENES };

  it("DEC-04 (i): a client without the capability keeps today's delivery; the gap is logged", async () => {
    const out = await applyLearnerAttemptHold(
      { ...base, body: document, scope, capable: false },
      { context: async () => CONTEXT, releases: vi.fn() },
    );
    expect(out.body).toBe(document);
    expect(out.protectedMedia.size).toBeGreaterThan(0);
    expect(logs.info).toHaveBeenCalledWith(
      expect.stringContaining('attempt_release.legacy_delivery'),
    );
    expect(logs.info.mock.calls[0]![0]).not.toContain('ref-1');
  });

  it('condition 2: generated boundary markers are withheld from a client without the capability', async () => {
    const generated = {
      ...document,
      scenes: SCENES.map((s) =>
        s.id === 'scene-check' ? { ...s, attemptBoundary: { boundaryActionIndex: 3 } } : s,
      ),
    };
    const out = await applyLearnerAttemptHold(
      { ...base, body: generated, scope, capable: false },
      { context: async () => CONTEXT, releases: vi.fn() },
    );
    expect(JSON.stringify(out.body)).not.toContain(SOLUTION_TEXT);
  });

  it('a capable client gets held scenes withheld until the backend releases them', async () => {
    const releases = vi.fn(async () => [
      {
        sceneId: 'scene-sol',
        activityId: 'exercise_solution:scene-sol',
        reason: 'verified_attempt' as const,
      },
    ]);
    const out = await applyLearnerAttemptHold(
      { ...base, body: document, scope, capable: true },
      { context: async () => CONTEXT, releases },
    );
    expect(releases).toHaveBeenCalledWith(
      expect.objectContaining({
        studentRef: 'ref-1',
        versionId: 'tpv-1',
        activities: expect.arrayContaining([
          expect.objectContaining({
            activityClass: 'exercise_solution',
            attemptQuizSceneId: 'scene-attempt',
          }),
        ]),
      }),
    );
    expect(out.heldSceneIds).toEqual(['scene-check']);
    const text = JSON.stringify(out.body);
    expect(text).not.toContain(SOLUTION_TEXT);
    expect(text).toContain('الحل: واي يساوي خمسة.');
  });

  it('fails closed: no student scope, or a failed release read, keeps everything held', async () => {
    const failing = vi.fn(async () => {
      throw new Error('unreachable');
    });
    for (const [s, releases] of [
      [null, vi.fn()],
      [scope, failing],
    ] as const) {
      const out = await applyLearnerAttemptHold(
        { ...base, body: document, scope: s, capable: true },
        { context: async () => CONTEXT, releases },
      );
      expect(out.heldSceneIds).toEqual(['scene-check', 'scene-sol']);
    }
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('attempt_release.read_failed'));
  });

  it('the gated per-scene read: held → withheld scene, released → the stored scene', async () => {
    const deps = (released: boolean) => ({
      context: async () => CONTEXT,
      loadScenes: async () => SCENES as never,
      releases: async () =>
        released
          ? [
              {
                sceneId: 'scene-check',
                activityId: 'one_slide_check:scene-check',
                reason: 'show_solution' as const,
              },
            ]
          : [],
    });
    const held = await applyLearnerAttemptHold(
      { ...base, body: checkScene(), scope, capable: true },
      deps(false),
    );
    expect(JSON.stringify(held.body)).not.toContain(SOLUTION_TEXT);
    const open = await applyLearnerAttemptHold(
      { ...base, body: checkScene(), scope, capable: true },
      deps(true),
    );
    expect(JSON.stringify(open.body)).toContain(SOLUTION_TEXT);
  });
});

describe('capability and media set', () => {
  it('reads the capability header, never authorizes by itself', () => {
    expect(
      declaresAttemptRelease(
        new Headers({ 'x-kafuo-client-capabilities': 'a, attempt_release_v1' }),
      ),
    ).toBe(true);
    expect(declaresAttemptRelease(new Headers())).toBe(false);
  });

  it('D6 (c): the media route protects every file a held scene references, cached per Stage', async () => {
    const load = vi.fn(async () => SCENES as unknown[]);
    const paths = await protectedMediaOfStage(STAGE, { load, now: () => 1 });
    expect(isProtectedMediaPath(paths, STAGE, ['media', 'tts-s-sol-abc.mp3'])).toBe(true);
    expect(isProtectedMediaPath(paths, STAGE, ['media', 'tts-x1-abc.mp3'])).toBe(true);
    expect(isProtectedMediaPath(paths, STAGE, ['media', 'other.png'])).toBe(false);
    await protectedMediaOfStage(STAGE, { load, now: () => 2 });
    expect(load).toHaveBeenCalledTimes(1);
    expect((await protectedMediaOfStage('stage-none', { load: async () => null })).size).toBe(0);
  });
});
