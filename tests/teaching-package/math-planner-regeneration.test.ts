// Planner V3 (22 Dec 2026): a scene of a labelled lesson is regenerated from the plan's own
// evidence, through the real regeneration service on real rows, and the package review then
// reads that Stage. The scene writer is stubbed unless a test says otherwise: what it is
// handed is the subject, and no model is ever called.
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import {
  insertAttempt,
  insertVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '@/lib/persistence/teaching-package';
import {
  createMathPlannerAssessments,
  type AssessmentBindingRecord,
} from '@/lib/server/teaching-package/math-planner-assessment';
import {
  boundQuizReferences,
  sealedDuties,
} from '@/lib/server/teaching-package/math-planner-evidence';
import { bookQuestionOf } from '@/lib/server/teaching-package/math-planner-stem';
import { MATH_PLANNER_V3 } from '@openmaic/generation';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import type { RegenerateOneSceneInput } from '@/lib/server/teaching-package/regenerate-one-scene';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';
import type {
  GenerationInputSnapshot,
  SourceVisualManifestEntry,
} from '@/lib/types/teaching-package';
import { makeDocument, makeOutline, makeSlideScene } from '../agent-runtime/_stage-fixtures';
import {
  lessonGuide,
  lessonUnits,
  mathLesson,
  teachingModel,
} from '../fixtures/math-planner-lesson';
import { whiteboardEpisodeContent } from '../fixtures/whiteboard-episode/episode-scene';

const mocks = vi.hoisted(() => ({ regenerate: vi.fn() }));
vi.mock('@/lib/server/teaching-package/regenerate-one-scene', async (original) => ({
  ...(await original<object>()),
  regenerateOneScene: mocks.regenerate,
}));

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

const TENANT = 'tenant-test';
const STAGE = 'stage-planner';
const VERSION = 'tpv-planner';
const ATTEMPT = 'tpa-planner';
const QUIZ = 'o-quiz';
const lesson = mathLesson();

/** An objective's quiz, bound by the plan to these exercises or to its conceptual question. */
function boundQuiz(labels: readonly string[], from = lesson, objective = 0) {
  const { records } = from.projection.pools.objectives[objective]!;
  const items = labels.map(
    (label) =>
      records.find(({ identity }) =>
        identity.kind === 'item' ? identity.label === label : identity.kind === label,
      )!,
  );
  const assessments = createMathPlannerAssessments(from.projection.pools);
  const [outline] = assessments.bind([
    {
      id: QUIZ,
      type: 'quiz',
      title: 'اختبار',
      description: '',
      keyPoints: items.map((item, index) => `[${item.ref}] هدف السؤال ${index + 1}`),
      sourceContentUnitIds: [...new Set(items.flatMap(({ unitIds }) => unitIds))],
      order: 2,
      quizConfig: { questionCount: labels.length, difficulty: 'medium', questionTypes: ['single'] },
    } as SceneOutline,
  ]);
  const duties = sealedDuties({ embeddedHolds: [], taskFigures: [] });
  const record = { ...assessments.record(), ...duties };
  expect(record.bindings[0]!.items).toHaveLength(labels.length);
  return { outline: outline!, record };
}

/** An exercise of the lesson in the book's own words. Every one of these slopes is 3. */
const slope = (label: string) => {
  const [reference] = boundQuizReferences(boundQuiz([label]).record.bindings[0], lesson.evidence);
  return {
    id: `q-${label}`,
    type: 'single',
    question: bookQuestionOf(reference!, lesson.evidence)!,
    options: [
      { label: '3', value: 'A' },
      { label: '5', value: 'B' },
    ],
    answer: ['A'],
  };
};
const SEVENTH = slope('7');
const EIGHTH = slope('8');

/**
 * The same lesson with a picture that exercise 8 cannot be read without. A quiz cannot show one
 * today, so no plan is offered such an item; what follows holds from the day it can.
 */
const FIGURE = {
  id: 'src-1',
  sha256: 'a'.repeat(64),
  sourceContentUnitIds: ['practice-1'],
  figureLabel: '(8)',
};
const pictured = mathLesson({
  units: lessonUnits().map((unit) => ({
    ...unit,
    text: unit.text.replace('8) (41, 43)', '8) في الشكل المجاور (41, 43)'),
  })),
  figures: [FIGURE],
  quizShowsFigures: true,
});
/** The picture as the Stage stores it. */
const STORED: SourceVisualManifestEntry = {
  ...FIGURE,
  contentResourceId: 'cs-1',
  pageNumber: 3,
  mimeType: 'image/png',
  servingPath: `/api/classroom-media/${STAGE}/media/src_1_aaaaaaaa.png`,
};

interface Case {
  /** The lesson the attempt was made from. */
  from?: typeof lesson;
  /** The objective of the quiz, by its order. */
  objective?: number;
  visuals?: SourceVisualManifestEntry[];
  /** Plan entries beside the quiz. */
  others?: SceneOutline[];
  /** The Scene of the plan entry `o-teach`, before the quiz, on these units. */
  taught?: string[];
  counts?: GenerationInputSnapshot['mathPlannerCounts'];
  snapshot?: (snapshot: GenerationInputSnapshot) => GenerationInputSnapshot;
  /** The attempt's Planner label; `null` for a lesson of today's Planner. */
  label?: string | null;
  items?: readonly string[];
  questions?: readonly object[];
  scene?: object;
  /** The Stage of a whiteboard lesson, with this scene alone on it. */
  whiteboard?: true;
  /** The plan entry of the quiz as the Stage has it now. */
  entry?: (outline: SceneOutline) => SceneOutline;
  record?: (record: AssessmentBindingRecord) => AssessmentBindingRecord | undefined;
  units?: ReturnType<typeof lessonUnits>;
  guide?: ReturnType<typeof lessonGuide>;
}

describe('a labelled lesson after its run', () => {
  let db: PGlite;
  let pool: PGlitePool;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', `postgres://planner-regeneration-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    mocks.regenerate.mockReset();
    mocks.regenerate.mockImplementation(async (input: RegenerateOneSceneInput) => ({
      ok: true,
      scene: { ...input.scene, updatedAt: (input.scene.updatedAt ?? 0) + 1 },
    }));
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });
  afterEach(async () => {
    await db.close();
    vi.unstubAllEnvs();
  });

  const store = () =>
    createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });

  async function saved(given: Case = {}) {
    const from = given.from ?? lesson;
    const { outline, record } = boundQuiz(given.items ?? ['8'], from, given.objective);
    const quiz = {
      ...makeSlideScene('quiz', STAGE, given.taught ? 3 : 2, 'اختبار'),
      outlineId: outline.id,
      type: 'quiz',
      teachingStage: {
        key: 'outcome_check_understanding',
        flowIndex: 2 * (given.objective ?? 0) + 2,
      },
      sourceContentUnitIds: outline.sourceContentUnitIds,
      content: { type: 'quiz', questions: given.questions ?? [EIGHTH] },
      actions: [],
      ...given.scene,
    } as unknown as AppScene;
    const opener = {
      ...makeSlideScene('open', STAGE, 1, 'ميل المستقيم'),
      outlineId: 'o-open',
      teachingStage: { key: 'lesson_opener', flowIndex: 0 },
    } as AppScene;
    const taught = given.taught
      ? [
          {
            ...makeSlideScene('teach', STAGE, 2, 'شرح'),
            outlineId: 'o-teach',
            actions: [
              {
                id: 'explain',
                type: 'speech',
                text: 'الميل نسبة التغير الرأسي إلى التغير الأفقي.',
              },
            ],
            teachingStage: { key: 'k', flowIndex: 1 },
            sourceContentUnitIds: given.taught,
          } as unknown as AppScene,
        ]
      : [];
    const plan = {
      ...makeOutline('planner'),
      outlines: [...(given.others ?? []), given.entry ? given.entry(outline) : outline],
      ...(given.visuals ? { sourceVisuals: given.visuals } : {}),
    };
    const document = makeDocument(
      STAGE,
      'Planner',
      given.whiteboard ? [quiz] : [opener, ...taught, quiz],
      plan,
    );
    await store().saveDocument({
      ...document,
      stage: {
        ...document.stage,
        language: 'ar-SA',
        ...(given.whiteboard ? { teachingMode: 'whiteboard' } : {}),
      } as never,
    });
    const learningItem = { type: 'lesson' as const, id: 'li-planner' };
    const aggregate = { tenantId: TENANT, learningItem };
    const label = given.label === undefined ? MATH_PLANNER_V3 : given.label;
    const retained = given.record ? given.record(record) : record;
    const stored = {
      learningItem,
      teachingModel,
      learningObjectives: from.objectives,
      contentUnitRefs: [],
      sourceRefs: [],
      generationContext: {},
      generationOptions: {},
      requirementDigest: '0'.repeat(64),
      requirementPreview: 'p',
      pdfContentSummary: null,
      requestedAt: 1,
      subjectCode: 'MATH',
      teachingFlow: from.flow,
      bookStructure: from.input.book,
      teacherGuide: given.guide ?? from.guide!,
      ...(label !== null ? { mathPlannerPromptVersion: label } : {}),
      ...(retained ? { mathPlannerAssessment: retained } : {}),
      ...(given.counts ? { mathPlannerCounts: given.counts } : {}),
    } as unknown as GenerationInputSnapshot;
    const inputSnapshot = given.snapshot ? given.snapshot(stored) : stored;
    await insertVersion(pool as never, {
      id: VERSION,
      aggregate,
      version: 1,
      status: 'draft',
      currentStageId: STAGE,
      currentAttemptId: ATTEMPT,
      teachingModel,
      now: 1,
    });
    await insertAttempt(pool as never, {
      id: ATTEMPT,
      aggregate,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'kafuo',
      teachingModel,
      inputSnapshot,
      now: 1,
    });
    await upsertSourceContext(pool as never, {
      tenantId: TENANT,
      attemptId: ATTEMPT,
      contentResourceId: 'cs-1',
      measuredSha256: 'a'.repeat(64),
      text: 'source',
      sourceKind: 'kafuo_normalized',
    });
    await upsertContentUnits(pool as never, {
      tenantId: TENANT,
      attemptId: ATTEMPT,
      units: (given.units ?? from.units).map((unit, orderIndex) => ({
        unitId: unit.id,
        orderIndex,
        role: 'INSTRUCTIONAL',
        subtype: unit.subtype ?? null,
        title: null,
        normalizedText: unit.text,
      })) as never,
    });
    return { inputSnapshot, outlines: plan.outlines };
  }

  async function regenerate(
    aiCallFor?: RegenerateOneSceneInput['aiCallFor'],
    /** The stored pictures whose file still holds the bytes its record names. */
    readable: readonly string[] = [],
  ) {
    const { regenerateSlideScene } =
      await import('@/lib/server/teaching-package/scene-regeneration');
    return regenerateSlideScene(
      { tenantId: TENANT, versionId: VERSION, stageId: STAGE, learnerKey: 'learner-planner' },
      'quiz',
      { instruction: 'أعد كتابة السؤال', reason: 'مراجعة', idempotencyKey: `key-${randomUUID()}` },
      {
        pool: pool as never,
        createRoute: (async () => ({
          aiCallFor:
            aiCallFor ??
            (() => async () => {
              throw new Error('no model is called here');
            }),
          assertAvailable: () => {},
          description: { mode: 'test' },
        })) as never,
        voice: async (scene) => scene,
        imageVisuals: async (_pool, plan) => ({
          visuals: (plan?.sourceVisuals ?? []).map((entry) => ({ entry, image: {} as never })),
          visionImages: readable.map((id) => ({ id, src: `data:image/png;base64,${id}` })),
        }),
      },
    );
  }
  async function restore(regenerationId: string) {
    const { restoreSlideScene } = await import('@/lib/server/teaching-package/scene-regeneration');
    return restoreSlideScene(
      pool as never,
      { tenantId: TENANT, versionId: VERSION, stageId: STAGE },
      regenerationId,
    );
  }
  /** Nothing was asked of a model and the Scene is the one that stood there. */
  const refusedBeforeAnyCall = async (readable: readonly string[] = []) => {
    await expect(regenerate(undefined, readable)).rejects.toMatchObject({
      code: 'SCENE_CONTENT_GENERATION_FAILED',
      details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
    });
    expect(mocks.regenerate).not.toHaveBeenCalled();
    expect(await liveQuestions()).toMatchObject([{ question: EIGHTH.question }]);
  };
  const handed = () => mocks.regenerate.mock.calls[0]![0] as RegenerateOneSceneInput;
  const liveQuestions = async () => {
    const document = await store().loadDocument(STAGE);
    const quiz = document!.scenes.find(({ id }) => id === 'quiz')!;
    return (quiz.content as unknown as { questions: Array<{ question: string }> }).questions;
  };
  /** What the package review states of the quizzes on the Stage as it is now. */
  async function reviewed({ inputSnapshot, outlines }: Awaited<ReturnType<typeof saved>>) {
    const { loadFactCheck } = await import('@/lib/server/teaching-package/package-review-facts');
    const { QUIZ_UNIT_NOT_TESTED } =
      await import('@/lib/server/teaching-package/quiz-unit-check-id');
    const document = await store().loadDocument(STAGE);
    const check = await loadFactCheck(
      pool as never,
      { tenantId: TENANT, versionId: VERSION },
      { teachingModel, inputSnapshot },
      ATTEMPT,
      document!.scenes,
      outlines,
    );
    return check!.stated.filter(
      (finding) => finding.check === QUIZ_UNIT_NOT_TESTED && finding.targetId === 'quiz',
    );
  }

  it('writes the quiz again from the same item, checks its identity, and discloses no other exercise', async () => {
    await saved();
    expect((await regenerate()).status).toBe(200);
    const input = handed();
    const references = input.checkQuizReferences!;
    expect(references.map(({ item }) => ('label' in item ? item.label : null))).toEqual(['8']);
    const asks = (question: { question: string }) =>
      input.checkQuizIdentityOf!(question.question, references[0]!, question);
    expect(asks(EIGHTH)).toBe('bound');
    // Item 7 has the same answer. Only the numbers it prints tell them apart.
    expect(asks(SEVENTH)).toBe('other');
    expect(input.checkQuizDeliveredOf!([EIGHTH, SEVENTH])).toMatchObject({ unmatched: 1 });
    const read = (input.sourceUnits ?? []).map(({ text }) => text).join('\n');
    expect(read).toContain('41');
    expect(read).not.toContain('31, 33');
  });

  it('keeps the rule it had for a lesson of today’s Planner, whatever else its attempt holds', async () => {
    await saved({ label: null });
    expect((await regenerate()).status).toBe(200);
    const input = handed();
    // Every keyed item of the units it cites, as before.
    expect(input.checkQuizReferences!.length).toBeGreaterThan(1);
    expect(input).not.toHaveProperty('checkQuizIdentityOf');
    expect(input).not.toHaveProperty('checkQuizDeliveredOf');
    expect(input.sourceUnits).toHaveLength(lesson.units.length);
    expect(input.sourceUnits!.some((unit) => 'subtype' in unit)).toBe(false);
  });

  const guideWith = (value: number) => {
    const guide = lessonGuide();
    for (const item of guide.items)
      if (item.contentUnitId === 'practice-1' && item.label === '8')
        item.answer = { type: 'number', value };
    return guide;
  };
  const settledGuide = () => {
    const guide = lessonGuide();
    for (const item of guide.items)
      if (item.contentUnitId === 'practice-1' && item.label === '8') item.status = 'settled';
    return guide;
  };
  const AT_LO_2 = { key: 'outcome_check_understanding', flowIndex: 4 };
  /** The record of the bound item with these fields changed under the digest it kept. */
  const editedItem =
    (change: object) =>
    (record: AssessmentBindingRecord): AssessmentBindingRecord => {
      const edited = structuredClone(record);
      Object.assign(edited.bindings[0]!.items[0]!, change);
      return edited;
    };
  const episodeAt = (flowIndex: number, cites: string[], teachingRole: string) =>
    ({
      id: 'o-teach',
      type: 'whiteboard-episode',
      teachingRole,
      title: 'شرح',
      description: '',
      keyPoints: [],
      order: 1,
      sourceContentUnitIds: cites,
      teachingStage: { key: 'k', flowIndex },
    }) as unknown as SceneOutline;
  const placed = (outline: SceneOutline) =>
    ({
      ...outline,
      teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
    }) as SceneOutline;
  it.each<[string, Case]>([
    ['added after the plan', { scene: { outlineId: 'o-inserted' } }],
    ['with an attempt that retained no binding', { record: () => undefined }],
    [
      'whose plan entry was given other points',
      { entry: (outline) => ({ ...outline, keyPoints: ['هدف آخر'] }) },
    ],
    [
      'whose plan entry cites another unit',
      { entry: (outline) => ({ ...outline, sourceContentUnitIds: ['check-1'] }) },
    ],
    ['that cites another unit itself', { scene: { sourceContentUnitIds: ['check-1'] } }],
    [
      'whose book item reads differently now',
      {
        units: lessonUnits().map((unit) => ({
          ...unit,
          text: unit.text.replace('(42, 46)', '(42, 47)'),
        })),
      },
    ],
    ['whose approved answer changed', { guide: guideWith(9) }],
    ['whose answer is settled and not approved', { guide: settledGuide() }],
    [
      'named like an engine attempt, which nobody recorded',
      { scene: { outlineId: 's-1-attempt' } },
    ],
    [
      'named like an engine attempt, which a person added',
      {
        scene: { outlineId: 's-1-attempt' },
        counts: { origins: { planned: [QUIZ], inserted: { 's-1-attempt': 'person' } } } as never,
      },
    ],
    ['that stands at the position of another objective', { scene: { teachingStage: AT_LO_2 } }],
    [
      'whose record names another skill',
      { record: editedItem({ skillUnitId: 'example-2', skillUnitIds: undefined }) },
    ],
    ['whose record names another part', { record: editedItem({ part: 2 }) }],
    ['whose record gives it a lower use', { record: editedItem({ priority: 4, use: 'recall' }) }],
    ['whose record names a picture', { record: editedItem({ figureIds: ['src-9'] }) }],
    [
      'whose item an exercise group solves',
      {
        // The same book with room for one more group: it solves every exercise of the lesson.
        snapshot: (snapshot) => ({
          ...snapshot,
          bookStructure: {
            ...snapshot.bookStructure!,
            exercisePolicy: {
              maxExercises: 40,
              minExercises: 40,
              maxExerciseSlides: 10,
              minExerciseSlides: 10,
            } as never,
          },
        }),
      },
    ],
    [
      'whose skill no earlier episode teaches',
      { others: [episodeAt(1, ['rule-1'], 'worked_example')], entry: placed },
    ],
    [
      'whose skill is only named by the lesson’s opening',
      { others: [episodeAt(1, ['example-1'], 'orientation')], entry: placed },
    ],
  ])('refuses a quiz %s before any model call', async (_name, given) => {
    await saved(given);
    await refusedBeforeAnyCall();
  });

  it('writes a quiz whose skill an earlier episode teaches', async () => {
    await saved({ others: [episodeAt(1, ['example-1'], 'worked_example')], entry: placed });
    expect((await regenerate()).status).toBe(200);
  });

  // Its binding is whole here: the label alone has to stop it.
  it.each<[string, Case]>([
    ['a quiz', {}],
    [
      'an episode',
      {
        whiteboard: true,
        scene: {
          type: 'whiteboard-episode',
          content: {
            ...whiteboardEpisodeContent(STAGE),
            program: { ...whiteboardEpisodeContent(STAGE).program, episodeId: QUIZ },
          },
          sourceContentUnitIds: ['example-1'],
        },
        entry: (outline) => ({
          ...outline,
          type: 'whiteboard-episode',
          teachingRole: 'worked_example',
          predecessorEpisodeIds: [],
          sourceContentUnitIds: ['example-1'],
        }),
      },
    ],
  ])(
    'refuses %s of a Planner this build does not know, though it is bound',
    async (_name, given) => {
      await saved({ ...given, label: 'later-planner' });
      await expect(regenerate()).rejects.toMatchObject({
        code: 'SCENE_CONTENT_GENERATION_FAILED',
        details: { failure: 'MATH_PLANNER_INELIGIBLE' },
      });
      expect(mocks.regenerate).not.toHaveBeenCalled();
    },
  );

  describe('a quiz whose item cannot be read without its picture', () => {
    it('is handed exactly that picture', async () => {
      await saved({ from: pictured, visuals: [STORED, { ...STORED, id: 'src-2' }] });
      expect((await regenerate(undefined, ['src-1', 'src-2'])).status).toBe(200);
      expect(handed().checkQuizFigures).toEqual([
        {
          id: 'src-1',
          src: 'data:image/png;base64,src-1',
          pageNumber: 3,
          sourceContentUnitIds: ['practice-1'],
        },
      ]);
    });

    it.each<[string, SourceVisualManifestEntry[], string[]]>([
      ['the Stage does not store it', [], ['src-1']],
      ['its file is gone or holds other bytes', [STORED], []],
      [
        'another picture was stored under its name',
        [{ ...STORED, sha256: 'b'.repeat(64) }],
        ['src-1'],
      ],
      [
        'it belongs to another unit now',
        [{ ...STORED, sourceContentUnitIds: ['practice-2'] }],
        ['src-1'],
      ],
    ])('is not written when %s', async (_name, visuals, readable) => {
      await saved({ from: pictured, visuals });
      await refusedBeforeAnyCall(readable);
    });

    it('is no concern of a quiz that needs none', async () => {
      await saved({ visuals: [STORED] });
      expect((await regenerate(undefined, ['src-1'])).status).toBe(200);
      expect(handed()).not.toHaveProperty('checkQuizFigures');
    });
  });

  describe('a Scene that would leave the lesson short of what it owes', () => {
    /** The next regeneration writes these questions. */
    const writing = (questions: readonly object[]) =>
      mocks.regenerate.mockImplementation(async (input: RegenerateOneSceneInput) => ({
        ok: true,
        scene: {
          ...input.scene,
          content: { type: 'quiz', questions },
          updatedAt: (input.scene.updatedAt ?? 0) + 1,
        },
      }));

    it.each([
      ['wrong key', { answer: ['B'] }],
      [
        'two right options',
        {
          options: [
            { value: 'A', label: '3' },
            { value: 'B', label: '3' },
          ],
        },
      ],
      ['wrong explanation', { analysis: 'الحل الصحيح هو 7π ≈ 21.99.' }],
    ] as const)(
      'does not regenerate or restore a practice question with %s',
      async (_name, change) => {
        const id = 'group-1-attempt';
        const bad = { ...EIGHTH, ...change };
        await saved({
          questions: [bad],
          scene: { outlineId: id },
          entry: (entry) => ({
            ...entry,
            id,
            keyPoints: ['8) ' + EIGHTH.question],
            sourceContentUnitIds: ['practice-1'],
          }),
          counts: { origins: { planned: [], inserted: { [id]: 'attempt' } } } as never,
          record: (record) => ({ ...record, bindings: [] }),
        });
        writing([EIGHTH]);
        const { regenerationId } = (await regenerate()).body as { regenerationId: string };
        await expect(restore(regenerationId)).rejects.toMatchObject({
          code: 'REGENERATION_NOT_RESTORABLE',
        });
        writing([bad]);
        await expect(regenerate()).rejects.toMatchObject({
          details: { failure: 'MATH_PLANNER_DEFECT_ADDED' },
        });
        expect(await liveQuestions()).toMatchObject([EIGHTH]);
      },
    );

    it('is not saved in place of a whole one', async () => {
      await saved();
      writing([SEVENTH]);
      await expect(regenerate()).rejects.toMatchObject({
        code: 'SCENE_CONTENT_GENERATION_FAILED',
        details: { failure: 'MATH_PLANNER_DEFECT_ADDED' },
      });
      expect(await liveQuestions()).toMatchObject([{ question: EIGHTH.question }]);
    });

    it('is not restored in place of a whole one, and a whole one is', async () => {
      await saved({ questions: [SEVENTH] });
      writing([EIGHTH]);
      const better = (await regenerate()).body as { regenerationId: string };
      expect(await liveQuestions()).toMatchObject([{ question: EIGHTH.question }]);
      await expect(restore(better.regenerationId)).rejects.toMatchObject({
        code: 'REGENERATION_NOT_RESTORABLE',
      });
      expect(await liveQuestions()).toMatchObject([{ question: EIGHTH.question }]);

      // The same item in other words: putting the old ones back loses nothing.
      const reworded = { ...EIGHTH, id: 'q-again' };
      writing([reworded]);
      const again = (await regenerate()).body as { regenerationId: string };
      expect(await liveQuestions()).toMatchObject([{ id: 'q-again' }]);
      await restore(again.regenerationId);
      expect(await liveQuestions()).toMatchObject([{ id: EIGHTH.id }]);
    });

    it('is not restored even in place of one with more faults', async () => {
      const foreign = { ...SEVENTH, id: 'q-foreign', question: 'ما عاصمة فرنسا؟' };
      await saved({ questions: [SEVENTH] });
      writing([EIGHTH]);
      const { regenerationId } = (await regenerate()).body as { regenerationId: string };
      // The live quiz went wrong after it, as an unguarded save can leave it. The plan is read
      // before the revision, so it is the plan that refuses.
      await db.query(
        `UPDATE document_scenes
            SET data = jsonb_set(data,'{content,questions}', $1::jsonb) WHERE id = 'quiz'`,
        [JSON.stringify([foreign, { ...foreign, id: 'q-foreign-2' }])],
      );
      await expect(restore(regenerationId)).rejects.toMatchObject({
        code: 'REGENERATION_NOT_RESTORABLE',
        details: {
          failure: 'MATH_PLANNER_DEFECT_ADDED',
          defects: expect.arrayContaining(['QUIZ_QUESTION_FOREIGN', 'QUIZ_ITEM_MISSING']),
        },
      });
      expect(await liveQuestions()).toHaveLength(2);
    });

    it('is not saved in place of one that was wrong already', async () => {
      await saved({ questions: [SEVENTH] });
      // The same fault in another text: the difference alone sees nothing new.
      writing([{ ...SEVENTH, id: 'q-again', analysis: 'شرح آخر.' }]);
      await expect(regenerate()).rejects.toMatchObject({
        details: { failure: 'MATH_PLANNER_DEFECT_ADDED', defects: ['QUIZ_QUESTION_FOREIGN'] },
      });
      expect(await liveQuestions()).toMatchObject([{ id: SEVENTH.id }]);
    });

    it.each([MATH_PLANNER_V3, null])(
      'is asked for without the private references (label %s)',
      async (label) => {
        const { inputSnapshot } = await saved({ label });
        const { ref } = inputSnapshot.mathPlannerAssessment!.bindings[0]!.items[0]!;
        const sent: unknown[][] = [];
        mocks.regenerate.mockImplementation(async (input: RegenerateOneSceneInput) => {
          await input.aiCallFor('scene-content:quiz')(`قواعد ${ref}`, `السؤال ${ref}`, []);
          return { ok: true, scene: { ...input.scene, updatedAt: 9 } };
        });
        await regenerate(() => async (...messages) => {
          sent.push(messages);
          return '';
        });
        const shown = label === null ? ref : 'ref';
        expect(sent).toEqual([[`قواعد ${shown}`, `السؤال ${shown}`, []]]);
      },
    );

    it('is saved and restored as before in a lesson of today’s Planner', async () => {
      await saved({ label: null });
      writing([SEVENTH]);
      const { regenerationId } = (await regenerate()).body as { regenerationId: string };
      expect(await liveQuestions()).toMatchObject([{ question: SEVENTH.question }]);
      await restore(regenerationId);
      expect(await liveQuestions()).toMatchObject([{ question: EIGHTH.question }]);
    });
  });

  it.each([
    [MATH_PLANNER_V3, ['CHECK_UNDERSTANDING', null]],
    [null, [undefined]],
  ])(
    'gives the episode that holds a check printed inside its passage that check (label %s)',
    async (label, subtypes) => {
      const board = whiteboardEpisodeContent(STAGE);
      const held = { unitId: 'example-1', taskId: 'example-1#1', text: '1) أوجد ميل المستقيم.' };
      const other = { ...held, unitId: 'example-2', text: 'سؤال شرح آخر' };
      await saved({
        label,
        whiteboard: true,
        scene: {
          type: 'whiteboard-episode',
          content: { ...board, program: { ...board.program, episodeId: QUIZ } },
          sourceContentUnitIds: ['example-1'],
        },
        entry: (outline) => ({
          ...outline,
          type: 'whiteboard-episode',
          teachingRole: 'worked_example',
          predecessorEpisodeIds: [],
          sourceContentUnitIds: ['example-1'],
        }),
        record: (record) => ({
          ...record,
          ...sealedDuties({ embeddedHolds: [held, other], taskFigures: [] }),
        }),
      });
      expect((await regenerate()).status).toBe(200);
      const units = handed().sourceUnits! as Array<{ id: string; text: string; subtype?: string }>;
      expect(units.filter(({ id }) => id === 'example-1').map(({ subtype }) => subtype)).toEqual(
        subtypes,
      );
      // The host's own check alone, beside the whole passage.
      expect(units.some(({ text }) => text === held.text)).toBe(label !== null);
      expect(units.some(({ text }) => text === other.text)).toBe(false);
    },
  );

  // The native edit refuses to touch a board with a stop, because nothing there can tell what
  // the stop is for. The plan's own record can.
  describe('a saved board that gives the learner a turn', () => {
    const check = {
      unitId: 'example-1',
      taskId: 'example-1#1',
      text: '1) أوجد ميل المستقيم المار بالنقطتين (51, 52)، (53, 58)',
    };
    const step = (id: string, say: string, text: string) => ({
      id,
      title: id,
      say,
      sentences: [{ id: `${id}-s`, text: say }],
      ops: [{ op: 'write', id: `${id}-w`, x: 100, y: id === 'ask' ? 100 : 300, text }],
    });
    /** The question, the learner's turn, the solution. */
    const board = (say: string, asked = check.text, stop = true) => {
      const steps = [
        step('ask', say, asked),
        step('solve', 'الآن نحسب الميل.', '(58 - 52) / (53 - 51) = 3'),
      ];
      const [first, second] = steps.map((entry) => ({
        id: `a-${entry.id}`,
        type: 'speech',
        text: entry.say,
      }));
      const pause = { id: 'a-pause', type: 'pause', purpose: 'thinking', resume: 'learner' };
      return {
        content: {
          type: 'whiteboard-episode',
          formatVersion: 1,
          program: { episodeId: QUIZ, title: 'اختبار', lang: 'ar', steps },
        },
        actions: [first, ...(stop ? [pause] : []), second],
      };
    };
    const SOUND = board('جربوا هذا السؤال قبل الحل.');
    const OTHER_WORDS = board('حاولوا فيه وحدكم أول.');
    const SPOILED = board('جربوا هذا السؤال قبل الحل.', check.text.replace('51', '61'));
    const onStage = (scene: object, given: Case & { owed?: (typeof check)[] } = {}) =>
      saved({
        ...given,
        whiteboard: true,
        scene: { type: 'whiteboard-episode', sourceContentUnitIds: ['example-1'], ...scene },
        entry: (outline) => ({
          ...outline,
          type: 'whiteboard-episode',
          teachingRole: 'worked_example',
          predecessorEpisodeIds: [],
          sourceContentUnitIds: ['example-1'],
        }),
        record: (record) => ({
          ...record,
          // This plan entry is a board here, so no quiz is bound under its id.
          bindings: [],
          ...sealedDuties({ embeddedHolds: given.owed ?? [check], taskFigures: [] }),
        }),
      });
    const writes = (scene: object) =>
      mocks.regenerate.mockImplementation(async (input: RegenerateOneSceneInput) => ({
        ok: true,
        scene: { ...input.scene, ...scene, updatedAt: (input.scene.updatedAt ?? 0) + 1 },
      }));
    const live = async () => {
      const { scenes } = (await store().loadDocument(STAGE))!;
      const { content, actions } = scenes.find(({ id }) => id === 'quiz')!;
      const { steps } = (content as unknown as ReturnType<typeof board>['content']).program;
      return {
        say: steps[0]!.say,
        asks: steps[0]!.ops[0]!.text,
        plays: actions!.map((a) => a.type),
      };
    };
    const turn = ['speech', 'pause', 'speech'];

    it.each([
      ['a sound one', SOUND],
      ['one an edit spoiled', SPOILED],
    ])('gives way to a new board whose own turn is proved: %s', async (_name, before) => {
      await onStage(before);
      writes(OTHER_WORDS);
      expect((await regenerate()).status).toBe(200);
      // The stops of the old board stay out of the edit. The new one brings its own.
      expect(handed().scene.actions!.map(({ type }) => type)).toEqual(['speech', 'speech']);
      expect(handed().scenes[0]!.actions!.map(({ type }) => type)).toEqual(turn);
      expect(await live()).toEqual({
        say: 'حاولوا فيه وحدكم أول.',
        asks: check.text,
        plays: turn,
      });
    });

    it.each([
      ['no turn', SOUND, board('حاولوا فيه وحدكم أول.', check.text, false)],
      ['a turn on another question', SOUND, SPOILED],
      ['the fault it had', SPOILED, SPOILED],
    ])('stays whole when the new board has %s', async (_name, before, after) => {
      await onStage(before);
      const kept = await live();
      writes(after);
      await expect(regenerate()).rejects.toMatchObject({
        details: { failure: 'MATH_PLANNER_DEFECT_ADDED' },
      });
      expect(await live()).toEqual(kept);
    });

    it('keeps its turn when the writer changes nothing', async () => {
      await onStage(SOUND);
      mocks.regenerate.mockImplementation(async (input: RegenerateOneSceneInput) => ({
        ok: true,
        unchanged: true,
        scene: input.scene,
      }));
      expect((await regenerate()).status).toBe(200);
      expect((await live()).plays).toEqual(turn);
    });

    it.each<[string, Case & { owed?: (typeof check)[] }]>([
      ['the plan owes no turn there', { owed: [] }],
      ['the lesson has no label', { label: null }],
    ])('is left to the native edit when %s', async (_name, given) => {
      await onStage(SOUND, given);
      expect((await regenerate()).status).toBe(200);
      expect(handed().scene.actions!.map(({ type }) => type)).toEqual(turn);
    });
  });

  // The new board would leave the check out, and nothing would tell.
  it('writes no board again when the record of what it owes is lost', async () => {
    const board = whiteboardEpisodeContent(STAGE);
    await saved({
      whiteboard: true,
      scene: {
        type: 'whiteboard-episode',
        content: { ...board, program: { ...board.program, episodeId: QUIZ } },
        sourceContentUnitIds: ['example-1'],
      },
      entry: (outline) => ({
        ...outline,
        type: 'whiteboard-episode',
        teachingRole: 'worked_example',
        predecessorEpisodeIds: [],
        sourceContentUnitIds: ['example-1'],
      }),
      record: (record) => ({ ...record, embeddedHolds: undefined }),
    });
    await expect(regenerate()).rejects.toMatchObject({ code: 'SCENE_CONTENT_GENERATION_FAILED' });
    expect(mocks.regenerate).not.toHaveBeenCalled();
  });

  it('offers the sole conceptual question its passage and no reference to be keyed from', async () => {
    const { records } = lesson.projection.pools.objectives[2]!;
    const concept = records.find(({ identity }) => identity.kind === 'concept')!;
    await saved({ items: ['concept'], objective: 2 });
    expect((await regenerate()).status).toBe(200);
    const input = handed();
    // The existing route for an unkeyed question: solved again, independently, or not written.
    expect(input.checkQuizReferences).toEqual([]);
    expect(input.sourceUnits!.map(({ id }) => id)).toEqual(concept.unitIds);
    // One question about something else was once counted as the conceptual one.
    const elsewhere = { ...EIGHTH, question: 'ما عاصمة فرنسا؟' };
    expect(input.checkQuizDeliveredOf!([elsewhere])).toEqual({ refs: [], unmatched: 1 });
  });

  describe('a quiz of two items', () => {
    /** The model answers with these questions, through the real one-scene regeneration. */
    const answering = async (questions: readonly object[]) => {
      const { regenerateOneScene } = await vi.importActual<
        typeof import('@/lib/server/teaching-package/regenerate-one-scene')
      >('@/lib/server/teaching-package/regenerate-one-scene');
      mocks.regenerate.mockImplementation(regenerateOneScene);
      const calls: string[] = [];
      const response = regenerate((stage) => async () => {
        calls.push(stage);
        return JSON.stringify(
          stage === 'scene-actions'
            ? [{ type: 'text', content: 'طيب يا شباب، خلونا الحين نحل هذي الأسئلة مع بعض.' }]
            : questions,
        );
      });
      return { calls, response };
    };
    const tagged = (question: object, reference: string) => ({ ...question, reference });
    /** Their skill is taught before them, so that the review speaks of the questions alone. */
    const TAUGHT: Case = {
      others: [episodeAt(1, ['example-1'], 'worked_example')],
      taught: ['example-1'],
      entry: placed,
    };

    it('is never shortened: one question for two writes nothing, and the review has nothing to say', async () => {
      const lessonRows = await saved({
        ...TAUGHT,
        items: ['7', '8'],
        questions: [SEVENTH, EIGHTH],
      });
      const { calls, response } = await answering([tagged(SEVENTH, 'ITEM_1')]);
      await expect(response).rejects.toMatchObject({
        code: 'SCENE_CONTENT_GENERATION_FAILED',
        details: { failure: 'CHECK_QUIZ_KEY_UNVERIFIED' },
      });
      expect(calls).toEqual(['scene-content:quiz']);
      expect(await liveQuestions()).toHaveLength(2);
      expect(await reviewed(lessonRows)).toEqual([]);
    });

    it('already short stays reported short by the review, whatever the saved counts say', async () => {
      const lessonRows = await saved({ ...TAUGHT, items: ['7', '8'], questions: [SEVENTH] });
      const whole = {
        objectiveRef: 'lo-1',
        outlineId: QUIZ,
        status: 'delivered',
        planned: 2,
        delivered: 2,
      };
      Object.assign(lessonRows.inputSnapshot, {
        mathPlannerCounts: {
          origins: { planned: [QUIZ], inserted: {} },
          delivered: { assessments: [whole] },
        },
      });
      const { response } = await answering([tagged(SEVENTH, 'ITEM_1')]);
      expect((await response).status).toBe(200);
      const [finding, ...rest] = await reviewed(lessonRows);
      expect(rest).toEqual([]);
      expect(finding).toMatchObject({ status: 'open', severity: 'high', teacherReason: null });
      expect(finding!.whatIsWrong).toContain('(41, 43)');
      expect(finding!.whatIsWrong).not.toContain('(31, 33)');

      // A second regeneration that brings the missing item back closes it.
      const again = await answering([tagged(EIGHTH, 'ITEM_2'), tagged(SEVENTH, 'ITEM_1')]);
      expect((await again.response).status).toBe(200);
      expect(await liveQuestions()).toHaveLength(2);
      expect(await reviewed(lessonRows)).toEqual([]);
    });
  });
});
