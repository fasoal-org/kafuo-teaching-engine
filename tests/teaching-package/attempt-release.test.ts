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
import {
  applyLearnerAttemptHold,
  AttemptHoldUnavailable,
  clearStageReleaseContextCache,
  helpSceneHold,
  isNewContentStage,
  stageHeldSet,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { sanitizeLearnerDelivery } from '@/lib/server/teaching-package/learner-quiz-delivery';
import {
  clearProtectedMediaCache,
  isProtectedMediaPath,
  ProtectedMediaUnknown,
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

/**
 * GTP remediation GT-09: the same scenes on a Stage with new content (the explanation's
 * speech carries a measured duration, which only g5.v16 records). The capability is
 * honoured only there, so every capable case below runs on it.
 */
function onNewContent<S extends { id: string }>(scenes: readonly S[]): S[] {
  return scenes.map((s) =>
    s.id === 'scene-explain'
      ? ({
          ...s,
          actions: (s as unknown as { actions: object[] }).actions.map((action, index) =>
            index === 0 ? { ...action, audioProvenance: { measuredDurationMs: 1200 } } : action,
          ),
        } as unknown as S)
      : s,
  );
}

beforeEach(() => {
  logs.info.mockClear();
  logs.warn.mockClear();
  clearProtectedMediaCache();
  clearStageReleaseContextCache();
});

describe('held activities and release events (DEC-04 a)', () => {
  it('finds the one-slide check and the exercise solution, never the explanation or quiz', () => {
    expect(held().map((a) => [a.sceneId, a.activityClass, a.attemptQuizSceneId])).toEqual([
      ['scene-check', 'one_slide_check', undefined],
      ['scene-sol', 'exercise_solution', 'scene-attempt'],
    ]);
  });

  it('the release matrix (GTP fix-plan V1.1 A4, owner ruling d-22/d-27; was DEC-04 a only)', () => {
    expect(releaseEventsFor('one_slide_check', 'MATH')).toEqual(['show_solution']);
    // A4 (changed expectation, owner ruling d-22/d-27): a MATH slide_try now opens by a
    // verified attempt or "show solution"; an independent application by a verified attempt;
    // a non-MATH check by either. The full matrix: `gtp11-a4-release-matrix.test.ts`.
    expect(releaseEventsFor('slide_try', 'math')).toEqual(['verified_attempt', 'show_solution']);
    expect(releaseEventsFor('independent_attempt', 'MATH')).toEqual(['verified_attempt']);
    expect(releaseEventsFor('one_slide_check', 'CHEMISTRY')).toEqual([
      'verified_attempt',
      'show_solution',
    ]);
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
    // GTP fix-plan V1.1 A4: a MATH check is never opened by a verified attempt (the event the
    // matrix does not list for it). Before A4 this case was a CHEMISTRY check opened by "show
    // solution", which the approved matrix now allows.
    expect([
      ...releasedActivityIds(
        activities,
        [
          {
            sceneId: 'scene-check',
            activityId: 'one_slide_check:scene-check',
            reason: 'verified_attempt',
          },
        ],
        'MATH',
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

  it('a held scene has no title until it is released', () => {
    const [check] = held();
    const stored = { ...checkScene(), title: SOLUTION_TEXT } as AppScene;
    const scene = withholdScene(stored, check!, { itemsCard: null, releaseEvents: [] });
    expect(scene.title).toBe('');
    expect(JSON.stringify(scene)).not.toContain(SOLUTION_TEXT);
    expect(stored.title).toBe(SOLUTION_TEXT);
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
    // R-291/R-292: today's links (no signing, nothing protected) on a Stage with no new content.
    expect(out.protectedMedia.size).toBe(0);
    expect(out.signLinks).toBe(false);
    await vi.waitFor(() =>
      expect(logs.info).toHaveBeenCalledWith(
        expect.stringContaining('attempt_release.legacy_delivery'),
      ),
    );
    expect(logs.info.mock.calls.map((call) => call[0]).join('')).not.toContain('ref-1');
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
      { ...base, body: { ...document, scenes: onNewContent(SCENES) }, scope, capable: true },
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
        { ...base, body: { ...document, scenes: onNewContent(SCENES) }, scope: s, capable: true },
        { context: async () => CONTEXT, releases },
      );
      expect(out.heldSceneIds).toEqual(['scene-check', 'scene-sol']);
    }
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining('attempt_release.read_failed'));
  });

  it('the gated per-scene read: held → withheld scene, released → the stored scene', async () => {
    const deps = (released: boolean) => ({
      context: async () => CONTEXT,
      loadScenes: async () => onNewContent(SCENES) as never,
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

  it('D6 (c): on a new-content Stage the media route protects every file a held scene references, cached for a TTL', async () => {
    const source = {
      scenes: withBoundary(SCENES, 'scene-check') as unknown[],
      stageSubjectCode: 'MATH',
      version: { id: 'tpv-1', tenantId: '1' },
    };
    const load = vi.fn(async () => source);
    let now = 1_000;
    const deps = { load, context: async () => CONTEXT, now: () => now };
    const paths = await protectedMediaOfStage(STAGE, deps);
    expect(isProtectedMediaPath(paths, STAGE, ['media', 'tts-s-sol-abc.mp3'])).toBe(true);
    expect(isProtectedMediaPath(paths, STAGE, ['media', 'tts-x1-abc.mp3'])).toBe(true);
    expect(isProtectedMediaPath(paths, STAGE, ['media', 'other.png'])).toBe(false);
    await protectedMediaOfStage(STAGE, deps);
    expect(load).toHaveBeenCalledTimes(1);
    // R-292: no per-request query; an edit is seen once the entry expires.
    now += 61_000;
    await protectedMediaOfStage(STAGE, deps);
    expect(load).toHaveBeenCalledTimes(2);
    expect((await protectedMediaOfStage('stage-none', { load: async () => null })).size).toBe(0);
  });

  it('R-292: a Stage with no new content protects nothing (today), whatever it holds', async () => {
    const context = vi.fn(async () => CONTEXT);
    const paths = await protectedMediaOfStage(STAGE, {
      load: async () => ({
        scenes: SCENES as unknown[],
        stageSubjectCode: 'MATH',
        version: { id: 'tpv-1', tenantId: '1' },
      }),
      context,
    });
    expect(paths.size).toBe(0);
    expect(context).not.toHaveBeenCalled();
  });
});

// --- review fixes M1, M3, M4, m7 ----------------------------------------------------------

/** The same scenes, the named one carrying a generated boundary marker (new content). */
function withBoundary<S extends { id: string }>(
  scenes: readonly S[],
  sceneId: string,
  boundaryActionIndex = sceneId === 'scene-check' ? 3 : 1,
): S[] {
  return scenes.map((s) =>
    s.id === sceneId ? ({ ...s, attemptBoundary: { boundaryActionIndex } } as S) : s,
  );
}

/** A check found only with the book map: no «تحقق» title, no cue (review M1 repro). */
function contextOnlyCheck(): AppScene {
  return {
    id: 'scene-ctx',
    stageId: STAGE,
    type: 'slide',
    order: 5,
    title: 'الميل والمقطع',
    sourceContentUnitIds: ['u-check'],
    content: { type: 'slide', contentRole: 'worked_example', canvas: { elements: [] } },
    actions: [
      { id: 'c1', type: 'speech', text: 'السؤال: اكتب المعادلة.', audioUrl: audio('c1') },
      { id: 'c2', type: 'speech', text: SOLUTION_TEXT, audioUrl: audio('c2') },
    ],
  } as unknown as AppScene;
}

describe('review M1: one held set everywhere, fail closed', () => {
  const base = { stageId: STAGE, versionId: 'tpv-1', tenantId: '1', scope: null };
  const scenes = [explainScene, contextOnlyCheck()];

  it('a context-only check is held by the learner read AND protected by the media route', async () => {
    const set = stageHeldSet(scenes as never, CONTEXT, 'MATH');
    expect(set.held.map((a) => a.sceneId)).toEqual(['scene-ctx']);
    // R-292: the media route enforces on a new-content Stage (a marker elsewhere on it).
    const source = {
      scenes: [...scenes, withBoundary([solutionScene], 'scene-sol')[0]] as unknown[],
      stageSubjectCode: 'MATH',
      version: { id: 'tpv-1', tenantId: '1' },
    };
    const paths = await protectedMediaOfStage('stage-ctx', {
      load: async () => source,
      context: async () => CONTEXT,
    });
    expect(isProtectedMediaPath(paths, STAGE, ['media', 'tts-c2-abc.mp3'])).toBe(true);
    // Structural alone would not see it (the reviewer's repro).
    expect(heldActivitiesOf(detectAttemptBoundaries(scenes as never, {}))).toEqual([]);
  });

  // R-290: the 503 applies only where the context changes the outcome.
  const failing = { context: async () => Promise.reject(new Error('db down')) };

  it('capable client + context failure → 503 (never a structural fallback)', async () => {
    await expect(
      applyLearnerAttemptHold(
        { ...base, body: { scenes: onNewContent(scenes) }, capable: true },
        failing,
      ),
    ).rejects.toBeInstanceOf(AttemptHoldUnavailable);
    // GT-09: on an existing package the capability is not honoured: today's document.
    const document = { scenes };
    const legacy = await applyLearnerAttemptHold(
      { ...base, body: document, capable: true },
      failing,
    );
    expect(legacy.body).toBe(document);
  });

  it("R-291: legacy client + context failure + no new content → today's document, links unsigned", async () => {
    const document = { scenes };
    const out = await applyLearnerAttemptHold({ ...base, body: document, capable: false }, failing);
    expect(out.body).toBe(document);
    expect(out.signLinks).toBe(false);
    expect(out.protectedMedia.size).toBe(0);
    await vi.waitFor(() =>
      expect(logs.warn).toHaveBeenCalledWith(
        expect.stringContaining('attempt_release.context_unavailable_legacy'),
      ),
    );
  });

  it('legacy client + new content + context failure → 503', async () => {
    await expect(
      applyLearnerAttemptHold(
        { ...base, body: { scenes: withBoundary(scenes, 'scene-ctx') }, capable: false },
        failing,
      ),
    ).rejects.toBeInstanceOf(AttemptHoldUnavailable);
  });

  it('N1: Help + context failure fails closed only for a capable request or new content', async () => {
    const hold = (stageScenes: unknown[], capable: boolean) =>
      helpSceneHold({
        stageId: STAGE,
        versionId: 'tpv-1',
        tenantId: '1',
        capable,
        scope: async () => null,
        deps: { ...failing, releases: null },
      })(stageScenes as never, stageScenes[1] as never);
    await expect(hold(scenes, false)).resolves.toBe(scenes[1]);
    // GT-09: a capable request on an existing package grounds as a legacy one.
    await expect(hold(scenes, true)).resolves.toBe(scenes[1]);
    await expect(hold(onNewContent(scenes), true)).rejects.toMatchObject({
      code: 'SCENE_RUNTIME_UNAVAILABLE',
    });
    await expect(hold(withBoundary(scenes, 'scene-ctx'), false)).rejects.toMatchObject({
      code: 'SCENE_RUNTIME_UNAVAILABLE',
    });
  });

  it('N2 / P2 GT-02a: a cold media-set load fault fails closed; a known legacy Stage returns empty on later fault', async () => {
    const failingLoad = vi.fn(async () => Promise.reject(new Error('db down')));
    // Cold load fault on an unclassified Stage must fail closed (ProtectedMediaUnknown).
    await expect(protectedMediaOfStage('stage-fail', { load: failingLoad })).rejects.toBeInstanceOf(
      ProtectedMediaUnknown,
    );
    let now = 1_000;
    // A Stage previously classified as legacy (no new content) still returns empty on a later fault.
    expect(
      (
        await protectedMediaOfStage('stage-legacy-known', {
          load: async () => ({
            scenes: scenes as unknown[],
            stageSubjectCode: 'MATH',
            version: null,
          }),
          now: () => now,
        })
      ).size,
    ).toBe(0);
    now += 61_000;
    expect(
      (
        await protectedMediaOfStage('stage-legacy-known', {
          load: failingLoad,
          now: () => now,
        })
      ).size,
    ).toBe(0);
    const generated = {
      scenes: withBoundary(scenes, 'scene-ctx') as unknown[],
      stageSubjectCode: 'MATH',
      version: { id: 'tpv-1', tenantId: '1' },
    };
    await protectedMediaOfStage('stage-known', {
      load: async () => generated,
      context: async () => CONTEXT,
      now: () => now,
    });
    now += 61_000;
    const deps = { load: failingLoad, now: () => now };
    await expect(protectedMediaOfStage('stage-known', deps)).rejects.toBeInstanceOf(
      ProtectedMediaUnknown,
    );
    // Never cached as "nothing protected".
    await expect(protectedMediaOfStage('stage-known', deps)).rejects.toBeInstanceOf(
      ProtectedMediaUnknown,
    );
  });

  it('N2: media context failure: today without new content (context not read), unknown with it', async () => {
    const source = (stageScenes: unknown[]) => ({
      scenes: stageScenes,
      stageSubjectCode: 'MATH',
      version: { id: 'tpv-1', tenantId: '1' },
    });
    const context = vi.fn(failing.context);
    const paths = await protectedMediaOfStage('stage-ctx-fail', {
      load: async () => source(scenes as unknown[]),
      context,
    });
    expect(paths.size).toBe(0);
    expect(context).not.toHaveBeenCalled();
    const load = vi.fn(async () => source(withBoundary(scenes, 'scene-ctx') as unknown[]));
    await expect(protectedMediaOfStage('stage-ctx-new', { load, context })).rejects.toBeInstanceOf(
      ProtectedMediaUnknown,
    );
    await expect(protectedMediaOfStage('stage-ctx-new', { load, context })).rejects.toBeInstanceOf(
      ProtectedMediaUnknown,
    );
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('condition 2: a typed question type marks a Stage as new content', async () => {
    const typedQuiz = {
      id: 'q-typed',
      type: 'quiz',
      content: { type: 'quiz', questions: [{ id: 'q', type: 'numeric', question: '؟' }] },
      actions: [],
    };
    expect(isNewContentStage([typedQuiz])).toBe(true);
    expect(isNewContentStage(SCENES)).toBe(false);
    const out = await applyLearnerAttemptHold(
      { ...base, body: { scenes: [...scenes, typedQuiz] }, capable: false },
      { context: async () => CONTEXT },
    );
    expect(JSON.stringify(out.body)).not.toContain(SOLUTION_TEXT);
  });
});

describe('review N3: an unknown subject never ungates a one-slide check', () => {
  it('no run subject and no Stage subject → the check is held, and a capable read withholds it', async () => {
    const unknown = { ...CONTEXT, subjectCode: null };
    const set = stageHeldSet(SCENES as never, unknown, null);
    expect(set.held.map((a) => a.activityClass)).toContain('one_slide_check');
    expect(set.ungated.map((a) => a.activityClass)).not.toContain('one_slide_check');
    const out = await applyLearnerAttemptHold(
      {
        stageId: STAGE,
        versionId: 'tpv-1',
        tenantId: '1',
        scope: null,
        capable: true,
        body: { scenes: onNewContent(SCENES) },
      },
      { context: async () => unknown },
    );
    expect(out.heldSceneIds).toContain('scene-check');
    expect(JSON.stringify(out.body)).not.toContain(SOLUTION_TEXT);
  });
});

describe('review M3 under A4: every matrix class now has an approved event, so it is held', () => {
  // GTP fix-plan V1.1 A4 (changed expectation, owner ruling d-22/d-27): before A4 a non-MATH
  // check had no approved event and kept today's (open) delivery; it is now held until a
  // verified attempt or "show solution". The no-event rule itself is unchanged.
  it('a non-MATH check is held (verified attempt or show solution), with the exercise', async () => {
    const chemistry = { ...CONTEXT, subjectCode: 'CHEMISTRY' };
    const set = stageHeldSet(SCENES as never, chemistry, null);
    expect(set.held.map((a) => a.activityClass).sort()).toEqual([
      'exercise_solution',
      'one_slide_check',
    ]);
    expect(set.ungated).toEqual([]);
    const out = await applyLearnerAttemptHold(
      {
        stageId: STAGE,
        versionId: 'tpv-1',
        tenantId: '1',
        scope: null,
        capable: true,
        body: { scenes: onNewContent(SCENES) },
      },
      { context: async () => chemistry },
    );
    expect(JSON.stringify(out.body)).not.toContain(SOLUTION_TEXT);
    expect([...out.heldSceneIds].sort()).toEqual(['scene-check', 'scene-sol']);
  });
});

describe('review M4 + N1: Help grounds on the held view where enforcement applies', () => {
  it('withholds a held scene for a capable request or new content, and fails closed', async () => {
    const make = (capable: boolean, context: () => Promise<typeof CONTEXT>) =>
      helpSceneHold({
        stageId: STAGE,
        versionId: 'tpv-1',
        tenantId: '1',
        capable,
        scope: async () => null,
        deps: { context, releases: null },
      });
    const text = (scene: unknown) => renderSceneText(scene as AppScene, { quizAnalysis: false });
    const generated = withBoundary(SCENES, 'scene-check');
    for (const [capable, stage] of [
      [true, onNewContent(SCENES)],
      [false, generated],
    ] as const) {
      const check = stage.find((s) => s.id === 'scene-check')!;
      const shown = await make(capable, async () => CONTEXT)(stage as never, check as never);
      expect(text(shown)).not.toContain(SOLUTION_TEXT);
      await expect(
        make(capable, async () => Promise.reject(new Error('down')))(
          stage as never,
          check as never,
        ),
      ).rejects.toMatchObject({ code: 'SCENE_RUNTIME_UNAVAILABLE' });
    }
  });

  it("N1: a legacy request on an existing package grounds on today's scene, with no reads", async () => {
    const scope = vi.fn(async () => null);
    const context = vi.fn(async () => CONTEXT);
    const releases = vi.fn(async () => []);
    const check = checkScene();
    const shown = await helpSceneHold({
      stageId: STAGE,
      versionId: 'tpv-1',
      tenantId: '1',
      capable: false,
      scope,
      deps: { context, releases },
    })(SCENES as never, check as never);
    expect(shown).toBe(check);
    expect(text(shown)).toContain(SOLUTION_TEXT);
    expect(scope).not.toHaveBeenCalled();
    expect(context).not.toHaveBeenCalled();
    expect(releases).not.toHaveBeenCalled();
    function text(scene: unknown) {
      return renderSceneText(scene as AppScene, { quizAnalysis: false });
    }
  });
});

describe('review m7: an activity never falls back to the slide explanation', () => {
  it('strips content.assistance.explanation on a scene with an activity, keeps hint/help', () => {
    const scene = {
      id: 's',
      type: 'slide',
      content: { type: 'slide', assistance: { hint: 'H', help: 'P', explanation: 'FULL ANSWER' } },
      actions: [{ id: 'a', type: 'activity', prompt: 'احسب', inputType: 'numeric' }],
    };
    const out = sanitizeLearnerDelivery(scene) as typeof scene;
    expect(out.content.assistance).toEqual({ hint: 'H', help: 'P' });
    const plain = { ...scene, actions: [] };
    expect((sanitizeLearnerDelivery(plain) as typeof scene).content.assistance.explanation).toBe(
      'FULL ANSWER',
    );
  });
});
